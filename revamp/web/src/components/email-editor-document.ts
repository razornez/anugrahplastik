import type { EmailNode } from "@/features/integrations/email-templates";

/** ProseMirror keeps mark/node attrs in null-prototype objects, which Server Actions cannot serialize. */
export function serializableEmailDocument(document: EmailNode): EmailNode {
  return JSON.parse(JSON.stringify(document)) as EmailNode;
}
