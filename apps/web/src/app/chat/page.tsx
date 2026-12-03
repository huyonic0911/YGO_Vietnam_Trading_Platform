import { Suspense } from 'react';
import { ChatApp } from '@/components/ChatApp';

export default function ChatPage() {
  return <Suspense><ChatApp /></Suspense>;
}
