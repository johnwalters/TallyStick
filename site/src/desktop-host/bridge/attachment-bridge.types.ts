import type { DocumentTools } from '../../shared/attachments';
export interface AttachmentBridge extends DocumentTools { start(): Promise<string>; }
