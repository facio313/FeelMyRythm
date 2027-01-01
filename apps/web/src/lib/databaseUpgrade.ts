/** Reject the blocked load but let subscribers resume when the original open request can run. */
export class DatabaseUpgradeBlocked extends Error {
  constructor(readonly resumed: Promise<void>) {
    super(
      '이전 버전의 앱이 저장소를 사용 중입니다. 다른 탭이나 앱 창을 닫으면 자동으로 이어갑니다. 계속 기다리면 다시 시도하세요.',
    );
    this.name = 'DatabaseUpgradeBlocked';
  }
}
