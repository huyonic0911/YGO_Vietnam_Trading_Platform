import { ProfileHub } from '@/components/ProfileHub';
import { t } from '@/messages/vi';

export const metadata = { title: t.profileHub.title };

export default function ProfilePage() {
  return <ProfileHub />;
}
