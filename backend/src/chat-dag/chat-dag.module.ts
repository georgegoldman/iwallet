import { Global, Module } from '@nestjs/common';
import { ChatDagController } from './chat-dag.controller.js';
import { SupabaseChatDagStore } from './chat-dag.store.js';
import { ChatEventStreamService } from './chat-event-stream.service.js';
import { ChatIngestQueueService } from './chat-ingest-queue.service.js';
import { ChatSearchIndexerService } from './chat-search-indexer.service.js';
import { MemWalChatSyncService } from './memwal-chat-sync.service.js';

@Global()
@Module({
  controllers: [ChatDagController],
  providers: [
    SupabaseChatDagStore,
    ChatIngestQueueService,
    ChatSearchIndexerService,
    ChatEventStreamService,
    MemWalChatSyncService,
  ],
  exports: [
    SupabaseChatDagStore,
    ChatIngestQueueService,
    ChatSearchIndexerService,
    ChatEventStreamService,
    MemWalChatSyncService,
  ],
})
export class ChatDagModule {}
