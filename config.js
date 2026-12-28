/*
 * The Little Match Girl · 리딩나우 듣기 도장판 — 연결 설정
 *
 * apiUrl: 구글 시트 + Apps Script 웹 앱 주소 (work/stampboard_sync/SETUP_GUIDE.md 참고)
 *   - 비워 두면: 이 기기의 브라우저(localStorage)에만 저장 (기존 방식 그대로)
 *   - 주소를 넣으면: 구글 시트와 실시간 동기화 (선생님 현황 · 다른 기기와 같은 도장 수)
 */
window.STAMPBOARD_CONFIG = {
  apiUrl: '',
  boardId: 'little_match_girl'
};
