// 홈택스 출처의 정의. 서비스 워커와 확장 프로그램 페이지가 함께 사용한다
const HOMETAX_URLS = ['https://hometax.go.kr/*', 'https://*.hometax.go.kr/*'];

const isHometax = (url) => {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && (hostname === 'hometax.go.kr' || hostname.endsWith('.hometax.go.kr'));
  } catch {
    return false;
  }
};
