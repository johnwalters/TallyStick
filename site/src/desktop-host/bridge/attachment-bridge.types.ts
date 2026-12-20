import type { DocumentTools } from '../../shared/attachments';
export interface AttachmentBridge extends DocumentTools { smoke?: boolean; start(): Promise<string>; }
