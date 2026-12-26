// 인증서 암호 입력칸 탐색과 입력. 서비스 워커와 암호화 암호 입력 창이 함께 사용한다
const certProbe = async () => { const nodes = [...document.querySelectorAll('input#input_cert_pw')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility === 'visible'); const visible = await Promise.all(nodes.map(e => new Promise(resolve => { const o = new IntersectionObserver(([entry]) => { o.disconnect(); resolve(entry.intersectionRatio > 0); }); o.observe(e); setTimeout(() => { o.disconnect(); resolve(false); }, 500); }))); return { origin: location.origin, count: visible.filter(Boolean).length }; };
const certInsert = async value => { if (location.protocol !== 'https:' || !(location.hostname === 'hometax.go.kr' || location.hostname.endsWith('.hometax.go.kr'))) return false; const f = [...document.querySelectorAll('input#input_cert_pw')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility === 'visible'); if (f.length !== 1 || f[0].value) return false; if (!await new Promise(r => { const o = new IntersectionObserver(([x]) => { o.disconnect(); r(x.intersectionRatio > 0); }); o.observe(f[0]); setTimeout(() => { o.disconnect(); r(false); }, 500); })) return false; if (!f[0].isConnected || f[0].value) return false; f[0].focus(); for (const c of value) if (!document.execCommand('insertText', false, c)) return false; return f[0].value === value; };

// 탭이 홈택스이고, 홈택스 출처 프레임 중 정확히 한 곳에 보이는 입력칸이 정확히 하나일 때만 위치를 돌려준다
async function certLocate(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!isHometax(tab.url)) return null;
  const probes = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: certProbe,
  });
  const matches = probes.filter((probe) => probe.result && isHometax(probe.result.origin) && probe.result.count > 0);
  if (matches.length !== 1 || matches[0].result.count !== 1) return null;
  return { tabId, frameId: matches[0].frameId, windowId: tab.windowId };
}

async function certFill(tabId, value) {
  const target = await certLocate(tabId);
  if (!target) return false;
  // 암호화 암호 입력 창에서 호출되면 홈택스 창이 뒤에 있으므로 먼저 앞으로 가져온다
  await chrome.windows.update(target.windowId, { focused: true });
  const [inserted] = await chrome.scripting.executeScript({
    target: { tabId: target.tabId, frameIds: [target.frameId] },
    func: certInsert,
    args: [value],
  });
  return !!inserted?.result;
}
