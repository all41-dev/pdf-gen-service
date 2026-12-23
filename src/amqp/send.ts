import { type Channel, type ConsumeMessage } from 'amqplib';
import { randomUUID } from 'node:crypto';
import type { PdfData } from '../pdfGeneration/generatePdfFromLatex';
import { PDF_QUEUE, QUEUE_OPTIONS, TIMEOUT_MS } from './config';
import { ReconnectingConnection, watchChannel } from './connection';
import { ServiceUnavailableError } from '../server/errors';

const REPLY_TO = 'amq.rabbitmq.reply-to';

type Pending = {
  resolve: (pdf: Buffer) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export interface PdfClient {
  /** Connects in the background, and keeps reconnecting if the connection is lost. */
  start: () => void;
  /** Rejects with ServiceUnavailableError when there is no connection. */
  requestPdf: (data: PdfData) => Promise<Buffer>;
}

export function createPdfClient(): PdfClient {
  const pending = new Map<string, Pending>(); // correlationId → waiting request
  let channel: Channel | undefined; // undefined while disconnected

  function handleReply(message: ConsumeMessage | null) {
    if (!message) return;
    const id = message.properties.correlationId;
    const request = pending.get(id);
    if (!request) return; // reply arrived after its request timed out

    pending.delete(id);
    clearTimeout(request.timer);
    if (message.properties.headers?.status === 200) {
      request.resolve(message.content);
    } else {
      request.reject(new Error(message.content.toString()));
    }
  }

  const connection = new ReconnectingConnection({
    name: 'pdf client',
    setup: async (conn) => {
      const ch = await conn.createChannel();
      await ch.assertQueue(PDF_QUEUE, QUEUE_OPTIONS);
      await ch.consume(REPLY_TO, handleReply, { noAck: true }); // the one reply listener
      watchChannel(conn, ch, 'pdf client');
      channel = ch;
    },
    onLost: () => {
      channel = undefined;
      // Replies can no longer arrive on this connection: fail the waiting requests now
      for (const [id, request] of pending) {
        clearTimeout(request.timer);
        pending.delete(id);
        request.reject(new ServiceUnavailableError());
      }
    },
  });

  async function requestPdf(data: PdfData): Promise<Buffer> {
    if (!channel) throw new ServiceUnavailableError();

    const correlationId = randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<Buffer>();

    const timer = setTimeout(() => {
      pending.delete(correlationId);
      reject(new Error('PDF generation timed out'));
    }, TIMEOUT_MS);
    pending.set(correlationId, { resolve, reject, timer });

    try {
      channel.sendToQueue(PDF_QUEUE, Buffer.from(JSON.stringify(data)), {
        correlationId,
        replyTo: REPLY_TO,
        contentType: 'application/json',
        persistent: true,
      });
    } catch {
      // the channel closed between the check above and the send
      clearTimeout(timer);
      pending.delete(correlationId);
      throw new ServiceUnavailableError();
    }

    return promise;
  }

  return { start: () => connection.start(), requestPdf };
}
