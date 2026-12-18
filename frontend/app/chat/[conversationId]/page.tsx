'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import TransactStudioClientLoader from '../../components/TransactStudioClientLoader';

/** Every chat room has its own shareable link: `/chat/<conversationId>`. */
export default function ChatConversationPage() {
  const params = useParams<{ conversationId?: string | string[] }>();
  const raw = params?.conversationId;
  const rawId = Array.isArray(raw) ? raw[0] : raw;
  let conversationId = rawId || null;
  if (rawId) {
    try {
      conversationId = decodeURIComponent(rawId);
    } catch {
      conversationId = rawId;
    }
  }
  return (
    <TransactStudioClientLoader
      initialView="chat"
      initialConversationId={conversationId}
    />
  );
}
