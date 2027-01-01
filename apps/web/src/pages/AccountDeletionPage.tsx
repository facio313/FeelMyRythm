import { Button, Card } from '@feelmyrythm/ui';
import { LogIn, Settings, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { portfolioSsoEnabled } from '../lib/runtimeMode';
import { useAuth } from '../lib/auth';

export function AccountDeletionPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="page page--narrow legal-page">
      <PageHeader
        eyebrow="Account deletion"
        title="FeelMyRythm 계정 삭제"
        description="앱을 설치하지 않아도 이 웹 경로에서 계정 삭제를 시작할 수 있습니다."
      />

      <div className="stack legal-page__sections">
        <Card>
          <div className="settings-heading">
            <Trash2 aria-hidden />
            <div>
              <h2>삭제되는 데이터</h2>
              <p className="subtle">삭제를 완료하면 계정을 복구할 수 없습니다.</p>
            </div>
          </div>
          <ul>
            <li>로그인 자격증명, 기기 보정, 개인 필기와 연습일지</li>
            <li>소유한 그룹·프로젝트·레퍼토리와 그 악보 원본</li>
            <li>다른 그룹의 멤버십과 개인 범위 데이터</li>
          </ul>
          <p>
            다른 사람이 소유한 그룹에는 공유 주석과 할 일이 남습니다. 내 이름은 삭제된 사용자로
            표시됩니다. 내가 쓴 일지에 연결된 할 일은 일지에서 분리되고 내 담당 지정은 해제됩니다.
            공유 내용에 직접 쓴 이름이나 연락처는 탈퇴 전에 확인해 주세요. 기기에만 만든 비로그인
            솔로 데이터는 계정과 분리되어 자동 삭제되지 않습니다.
          </p>
        </Card>

        <Card>
          <h2>삭제 요청 시작</h2>
          {portfolioSsoEnabled() ? (
            <>
              <p>
                중앙 로그인 계정은 운영자에게 FeelMyRythm 계정과 데이터 삭제를 요청하세요. 가입한
                주소에서 메일을 보내고 본인 확인 방법과 접수 여부를 확인해 주세요. 중앙 계정 전체도
                삭제하려면 별도로 범위를 알려 주세요.
              </p>
              <a
                className="text-link"
                href={
                  'mailto:privacy@bonifacio.work?subject=FeelMyRythm%20%EA%B3%84%EC%A0%95%20%EB%B0%8F%20%EB%8D%B0%EC%9D%B4%ED%84%B0%20%EC%82%AD%EC%A0%9C%20%EC%9A%94%EC%B2%AD&body=FeelMyRythm%20%EA%B3%84%EC%A0%95%20%EB%B0%8F%20%EA%B4%80%EB%A0%A8%20%EB%8D%B0%EC%9D%B4%ED%84%B0%20%EC%82%AD%EC%A0%9C%EB%A5%BC%20%EC%9A%94%EC%B2%AD%ED%95%A9%EB%8B%88%EB%8B%A4.%20%EB%B3%B8%EC%9D%B8%20%ED%99%95%EC%9D%B8%20%EC%A0%88%EC%B0%A8%EC%99%80%20%EC%82%AD%EC%A0%9C%20%EB%B2%94%EC%9C%84%2C%20%EC%B2%98%EB%A6%AC%20%EA%B2%B0%EA%B3%BC%EB%A5%BC%20%EC%95%88%EB%82%B4%ED%95%B4%20%EC%A3%BC%EC%84%B8%EC%9A%94.'
                }
              >
                삭제 요청 메일 쓰기
              </a>
              <p>
                메일을 직접 전송한 뒤 처리 결과를 확인해 주세요. 중앙 로그인 차단만으로는 앱
                데이터가 삭제되지 않습니다.
              </p>
            </>
          ) : (
            <>
              <p>
                본인 확인을 위해 로그인한 뒤 설정의 계정 섹션에서 이메일과 재인증 정보를 입력합니다.
                요청이 끝나면 모든 기기에서 로그아웃됩니다.
              </p>
              <Button
                variant="danger"
                onClick={() => {
                  if (user) {
                    void navigate('/settings', { state: { openAccountDeletion: true } });
                    return;
                  }
                  void navigate('/login', {
                    state: { returnTo: '/delete-account' },
                  });
                }}
              >
                {user ? <Settings size={18} aria-hidden /> : <LogIn size={18} aria-hidden />}
                {user ? '계정 설정에서 삭제 계속하기' : '로그인하고 삭제 계속하기'}
              </Button>
            </>
          )}
        </Card>

        <p className="subtle legal-page__footnote">
          삭제 과정에 문제가 있으면 privacy@bonifacio.work로 계정 이메일과 오류 발생 시각을 알려
          주세요. 비밀번호나 인증 토큰은 보내지 마세요.
        </p>
      </div>
    </div>
  );
}
