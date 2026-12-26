// GitHub 별 요청. 성공 횟수와 요청 기록만 이 Chrome 프로필에 남긴다
const STAR_URL = 'https://github.com/Mineru98/AgentPass';
const STAR_KEY = 'starPrompt';
const STAR_FIRST_USES = 5; // 이만큼 성공한 뒤에 처음 요청한다
const STAR_INTERVAL = 30 * 24 * 60 * 60 * 1000; // 다시 요청하기까지의 최소 기간
const STAR_MAX_SHOWN = 3;

async function starRead() {
  const { [STAR_KEY]: saved } = await chrome.storage.local.get(STAR_KEY);
  return { uses: 0, shown: 0, nextAt: 0, done: '', ...saved };
}

async function starUpdate(change) {
  const next = { ...await starRead(), ...change };
  await chrome.storage.local.set({ [STAR_KEY]: next });
  return next;
}

async function starCountUse() {
  const state = await starRead();
  return state.done ? state : starUpdate({ uses: state.uses + 1 });
}

function starDue(state) {
  return !state.done && state.uses >= STAR_FIRST_USES && state.shown < STAR_MAX_SHOWN && Date.now() >= state.nextAt;
}

// 로그인 직후에만 부른다. 카드가 실제로 보였을 때만 요청한 것으로 기록한다
async function starAfterLogin(tabId) {
  const state = await starCountUse();
  if (!starDue(state)) return;
  for (let i = 0; i < 3; i++) {
    try {
      const reply = await chrome.tabs.sendMessage(tabId, { type: 'starPrompt' });
      if (reply?.shown) await starUpdate({ shown: state.shown + 1, nextAt: Date.now() + STAR_INTERVAL });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000)); // 로그인 뒤 화면이 바뀌는 중
    }
  }
}

async function handleStarOpen() {
  await starUpdate({ done: 'opened' });
  await chrome.tabs.create({ url: STAR_URL });
}

async function handleStarNever() {
  await starUpdate({ done: 'declined' });
}
