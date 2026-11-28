export const DEFAULT_QUESTIONS = [
  '지금 이 사이트에 들어가려는 이유는 무엇인가요?',
  '들어가서 구체적으로 무엇을 하려고 하나요?',
  '그 일은 지금 내 목표와 어떤 관련이 있나요?',
  '지금 꼭 해야 하나요, 아니면 나중에 해도 되나요?',
  '들어가기 직전, 내 기분(지루함·피곤·불안 등)은 어떤가요?',
  '이 사이트 대신 할 수 있는 더 나은 행동은 무엇인가요?',
  '몇 분 안에 무엇을 끝내고 나올 건가요?',
  '목적을 달성했다는 기준은 무엇인가요?',
  '지난번 이 사이트에서 계획보다 오래 머문 적이 있나요? 이번엔 어떻게 막을 건가요?',
  '나온 직후 바로 할 업무는 무엇인가요?',
];
export const DEFAULT_SETTINGS = {
  blocked_sites: ['youtube.com', 'instagram.com'],
  allowed_sites: ['notion.so', 'docs.google.com', 'github.com'],
  allowed_apps: ['notion.exe', 'excel.exe', 'winword.exe', 'powerpnt.exe', 'code.exe'],
  questions: [],
  pass_minutes: [5, 10, 15],
  session_presets: [25, 50, 90],
};
export const MIN_ANSWER_CHARS = 5;

export function hostMatches(host, domain) {
  host = (host || '').toLowerCase().replace(/^www\./, '');
  domain = (domain || '').toLowerCase().trim().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  return !!domain && (host === domain || host.endsWith('.' + domain));
}
export function questionsOf(settings) {
  const q = (settings.questions || []).filter((s) => s && s.trim());
  return q.length ? q : DEFAULT_QUESTIONS;
}
