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
