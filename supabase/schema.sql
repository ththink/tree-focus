-- Focus Tree: Supabase 스키마
-- Supabase 대시보드 > SQL Editor 에 붙여넣고 실행하세요.
-- 모든 테이블은 RLS로 "본인 데이터만" 접근 가능 → 여러 사용자가 같은 프로젝트를 써도 안전합니다.

create extension if not exists pgcrypto;

-- 사용자 설정 (차단/허용 목록, 질문)
create table if not exists public.settings (
  user_id       uuid primary key default auth.uid() references auth.users on delete cascade,
  blocked_sites text[] not null default array['youtube.com','instagram.com'],
  allowed_sites text[] not null default array['notion.so','docs.google.com','github.com'],
  allowed_apps  text[] not null default array['notion.exe','excel.exe','winword.exe','powerpnt.exe','code.exe'],
  questions     jsonb  not null default '[]'::jsonb,   -- 비어 있으면 앱 기본 질문 사용
  pass_minutes  int[]  not null default array[5,10,15],
  updated_at    timestamptz not null default now()
);

-- 목표 (나무 1그루 = 목표 1개)
create table if not exists public.goals (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  title        text not null,
  due_date     date,
  target_hours int  not null default 50,   -- 이 시간을 채우면 나무 완성
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- 현재 집중 세션 상태 (확장 ↔ 데스크톱 공유)
create table if not exists public.focus_state (
  user_id    uuid primary key default auth.uid() references auth.users on delete cascade,
  active     boolean not null default false,
  goal_id    uuid references public.goals on delete set null,
  started_at timestamptz,
  updated_at timestamptz not null default now()
);

-- 집중한 1분 단위 기록. (user_id, minute) PK → 확장/데스크톱이 같은 분을 동시에 기록해도 중복 없음
create table if not exists public.focus_minutes (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  minute  timestamptz not null,
  goal_id uuid references public.goals on delete cascade,
  source  text not null,
  primary key (user_id, minute)
);
create index if not exists focus_minutes_goal_idx on public.focus_minutes (goal_id);

-- 차단 사이트 진입 시 10문항 답변 기록
create table if not exists public.gate_logs (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  site       text not null,
  answers    jsonb not null,
  minutes    int not null,
  created_at timestamptz not null default now()
);

-- 이탈 감지 기록
create table if not exists public.distraction_events (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  source     text not null,    -- 'chrome' | 'desktop'
  target     text not null,    -- 도메인 또는 프로세스명
  created_at timestamptz not null default now()
);

-- RLS: 본인 행만
do $$
declare t text;
begin
  foreach t in array array['settings','goals','focus_state','focus_minutes','gate_logs','distraction_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists own_rows on public.%I', t);
    execute format('create policy own_rows on public.%I for all using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;

-- =====================================================================
-- v0.2: 나무 건강(시듦·병듦) + 정해진 시간 세션
-- 이미 위 내용을 실행했어도 이 파일 전체를 다시 실행하면 됩니다 (재실행 안전).
-- 건강도 증감은 모두 서버 트리거가 처리 → 확장/데스크톱 중복 계산 없음, 사용자가 임의 수정 불가
-- =====================================================================
alter table public.goals add column if not exists health int not null default 100;
alter table public.goals drop constraint if exists goals_health_range;
alter table public.goals add constraint goals_health_range check (health between 0 and 100);
alter table public.focus_state add column if not exists ends_at timestamptz;
alter table public.focus_state add column if not exists duration_min int;
alter table public.settings add column if not exists session_presets int[] not null default array[25,50,90];
alter table public.distraction_events add column if not exists goal_id uuid references public.goals on delete cascade;

create table if not exists public.health_events (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references auth.users on delete cascade,
  goal_id      uuid not null references public.goals on delete cascade,
  delta        int not null,
  reason       text not null,
  health_after int not null,
  created_at   timestamptz not null default now()
);
alter table public.health_events enable row level security;
drop policy if exists own_read on public.health_events;
create policy own_read on public.health_events for select using (user_id = auth.uid());

-- 건강도(health)는 클라이언트가 직접 못 바꾸게 컬럼 권한 제한
revoke insert, update on public.goals from anon, authenticated;
grant insert (title, due_date, target_hours, active) on public.goals to authenticated;
grant update (title, due_date, target_hours, active) on public.goals to authenticated;

-- 규칙 (수치 조정은 여기서)
create or replace function public._health(p_user uuid, p_goal uuid, p_delta int, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare h int;
begin
  update goals set health = greatest(0, least(100, health + p_delta))
   where id = p_goal and user_id = p_user returning health into h;
  if found then
    insert into health_events (user_id, goal_id, delta, reason, health_after) values (p_user, p_goal, p_delta, p_reason, h);
  end if;
end $$;
revoke execute on function public._health(uuid, uuid, int, text) from public, anon, authenticated;

-- 이탈 1회(같은 대상은 클라이언트가 1분에 1회만 기록) → -5
create or replace function public.trg_distraction() returns trigger
language plpgsql security definer set search_path = public as $$
declare g uuid;
begin
  select goal_id into g from focus_state where user_id = new.user_id and active;
  new.goal_id := g;
  if g is not null then perform _health(new.user_id, g, -5, 'distraction:' || new.target); end if;
  return new;
end $$;
drop trigger if exists distraction_health on public.distraction_events;
create trigger distraction_health before insert on public.distraction_events
  for each row execute function public.trg_distraction();

-- 집중 10분마다 → +5 (병든 상태(40 미만)면 +10). 문장 단위 트리거라 여러 분을 한 번에 올려도 정확히 계산
create or replace function public.trg_focus_minute() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; total int; i int; h int;
begin
  for r in select user_id, goal_id, count(*) as added from new_rows where goal_id is not null group by 1, 2 loop
    select count(*) into total from focus_minutes where goal_id = r.goal_id;
    for i in 1 .. (total / 10) - ((total - r.added) / 10) loop
      select health into h from goals where id = r.goal_id;
      perform _health(r.user_id, r.goal_id, case when h < 40 then 10 else 5 end, 'focus_10min');
    end loop;
  end loop;
  return null;
end $$;
drop trigger if exists focus_minute_health on public.focus_minutes;
create trigger focus_minute_health after insert on public.focus_minutes
  referencing new table as new_rows for each statement execute function public.trg_focus_minute();

-- 세션 종료: 정해진 시간 완주 → +10 / 중도 포기 → -10
create or replace function public.trg_session_end() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.active and not new.active and old.goal_id is not null and old.ends_at is not null then
    if now() < old.ends_at - interval '30 seconds' then
      perform _health(old.user_id, old.goal_id, -10, 'early_stop');
    else
      perform _health(old.user_id, old.goal_id, 10, 'session_complete');
    end if;
  end if;
  return null;
end $$;
drop trigger if exists session_end_health on public.focus_state;
create trigger session_end_health after update on public.focus_state
  for each row execute function public.trg_session_end();

-- =====================================================================
-- v0.3: 부정 방지 (클라이언트가 보낸 시간·기록을 서버가 검증)
-- =====================================================================
-- 세션 시작/종료 시각은 서버가 정함 → ends_at 을 과거로 보내 '완주 +10'을 반복하는 꼼수 차단
create or replace function public.trg_session_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.active and (tg_op = 'INSERT' or not old.active) then
    new.duration_min := least(240, greatest(5, coalesce(new.duration_min, 25)));
    new.started_at   := now();
    new.ends_at      := now() + make_interval(mins => new.duration_min);
  elsif tg_op = 'UPDATE' and old.active then
    -- 진행 중인 세션의 목표·시간은 바꿀 수 없음 (종료만 가능)
    new.goal_id := old.goal_id; new.started_at := old.started_at;
    new.ends_at := old.ends_at; new.duration_min := old.duration_min;
  end if;
  return new;
end $$;
drop trigger if exists session_guard on public.focus_state;
create trigger session_guard before insert or update on public.focus_state
  for each row execute function public.trg_session_guard();

-- 집중 기록은 '지금 진행 중인 세션의 목표'에 '방금 지난 1~3분'만 허용 (아니면 조용히 무시)
create or replace function public.trg_minute_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.minute := date_trunc('minute', new.minute);
  if new.minute < now() - interval '3 minutes' or new.minute > now() then return null; end if;
  if not exists (select 1 from focus_state s where s.user_id = new.user_id and s.goal_id = new.goal_id
                 and new.minute >= date_trunc('minute', s.started_at) and new.minute < s.ends_at
                 and (s.active or s.updated_at > now() - interval '3 minutes')) then
    return null;
  end if;
  return new;
end $$;
drop trigger if exists minute_guard on public.focus_minutes;
create trigger minute_guard before insert on public.focus_minutes
  for each row execute function public.trg_minute_guard();

-- =====================================================================
-- v0.4: 세션 기록 + 오프라인 재전송 허용 + 7일 통계
-- =====================================================================
create table if not exists public.sessions (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references auth.users on delete cascade,
  goal_id      uuid references public.goals on delete cascade,
  duration_min int not null,
  started_at   timestamptz not null,
  ends_at      timestamptz not null,
  ended_at     timestamptz,
  result       text            -- 'complete' | 'early_stop' (진행 중이면 null)
);
create index if not exists sessions_user_idx on public.sessions (user_id, started_at desc);
alter table public.sessions enable row level security;
drop policy if exists own_read on public.sessions;
create policy own_read on public.sessions for select using (user_id = auth.uid());

-- 세션 시작/종료 → 세션 기록 + 건강 (완주 +10 / 포기 -10)
create or replace function public.trg_session_end() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.active and (tg_op = 'INSERT' or not old.active) then
    insert into sessions (user_id, goal_id, duration_min, started_at, ends_at)
    values (new.user_id, new.goal_id, new.duration_min, new.started_at, new.ends_at);
  elsif tg_op = 'UPDATE' and old.active and not new.active then
    update sessions set ended_at = now(),
           result = case when now() < old.ends_at - interval '30 seconds' then 'early_stop' else 'complete' end
     where user_id = old.user_id and ended_at is null;
    if old.goal_id is not null and old.ends_at is not null then
      if now() < old.ends_at - interval '30 seconds' then
        perform _health(old.user_id, old.goal_id, -10, 'early_stop');
      else
        perform _health(old.user_id, old.goal_id, 10, 'session_complete');
      end if;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists session_end_health on public.focus_state;
create trigger session_end_health after insert or update on public.focus_state
  for each row execute function public.trg_session_end();

-- 집중 기록: 그 목표의 세션 시간 안에 있는 분만 인정 (최근 6일). 오프라인으로 늦게 도착해도 OK
create or replace function public.trg_minute_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.minute := date_trunc('minute', new.minute);
  if new.minute > now() then return null; end if;
  if not exists (select 1 from sessions s
                 where s.user_id = new.user_id and s.goal_id = new.goal_id
                   and s.started_at > now() - interval '6 days'
                   and new.minute >= date_trunc('minute', s.started_at)
                   and new.minute < coalesce(least(s.ended_at, s.ends_at), s.ends_at)) then
    return null;
  end if;
  return new;
end $$;

-- 최근 N일 통계 (사용자 시간대 기준)
create or replace function public.focus_stats(p_days int default 7, p_tz text default 'Asia/Seoul')
returns table (day date, focus_min int, distractions int, completed int, given_up int)
language sql stable security invoker set search_path = public as $$
  with d as (
    select generate_series((now() at time zone p_tz)::date - (least(greatest(p_days, 1), 90) - 1),
                           (now() at time zone p_tz)::date, interval '1 day')::date as day
  )
  select d.day,
    (select count(*) from focus_minutes m where m.user_id = auth.uid() and (m.minute at time zone p_tz)::date = d.day)::int,
    (select count(*) from distraction_events e where e.user_id = auth.uid() and (e.created_at at time zone p_tz)::date = d.day)::int,
    (select count(*) from sessions s where s.user_id = auth.uid() and s.result = 'complete' and (s.started_at at time zone p_tz)::date = d.day)::int,
    (select count(*) from sessions s where s.user_id = auth.uid() and s.result = 'early_stop' and (s.started_at at time zone p_tz)::date = d.day)::int
  from d order by d.day
$$;
grant execute on function public.focus_stats(int, text) to authenticated;
