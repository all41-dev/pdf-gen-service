import { ConsumeMessage, Channel } from 'amqplib';
import { generatePdfFromLatex } from '../pdfGeneration/generatePdfFromLatex';
import { PdfData } from '../pdfGeneration/generatePdfFromLatex';
import { QUEUE_OPTIONS } from './config';
import { ReconnectingConnection, watchChannel } from './connection';

/** Runs an action on the channel. If the channel is gone, logs it instead of throwing. */
function tryOnChannel(
  receiverId: number,
  what: string,
  action: () => void,
): void {
  try {
    action();
  } catch (error) {
    console.error(` [receiver ${receiverId}] could not ${what}:`, error);
  }
}

// Never throws: it is started with `void`, so a throw here would be an unhandled rejection
async function handleJob(
  channel: Channel,
  message: ConsumeMessage,
  receiverId: number,
) {
  const { correlationId, replyTo } = message.properties;
  try {
    const job = JSON.parse(message.content.toString()) as PdfData;

    console.log(` [receiver ${receiverId}]: generating`);
    const pdf = await generatePdfFromLatex(job.latex, job.images);
    if (replyTo) {
      tryOnChannel(receiverId, 'send the PDF', () =>
        channel.sendToQueue(replyTo, pdf, {
          correlationId,
          contentType: 'application/pdf',
          headers: { status: 200 },
        }),
      );
    }
    console.log(` [receiver ${receiverId}]: done`);
  } catch (error) {
    console.error(` [receiver ${receiverId}] job failed:`, error);
    if (replyTo) {
      tryOnChannel(receiverId, 'send the error', () =>
        channel.sendToQueue(
          replyTo,
          Buffer.from(JSON.stringify({ error: String(error) })),
          {
            correlationId,
            contentType: 'application/json',
            headers: { status: 500 },
          },
        ),
      );
    }
  } finally {
    // If the channel is gone, the broker requeues the job for another worker
    tryOnChannel(receiverId, 'acknowledge the job', () => channel.ack(message));
  }
}

/** Starts consuming in the background. Returns before the connection is up. */
export function startReceivers(
  queueName: string,
  count: number,
): ReconnectingConnection {
  const connection = new ReconnectingConnection({
    name: 'worker',
    setup: async (conn) => {
      for (let i = 1; i <= count; i++) {
        const channel = await conn.createChannel();
        watchChannel(conn, channel, `receiver ${i}`);
        await channel.assertQueue(queueName, QUEUE_OPTIONS);
        await channel.prefetch(1);

        await channel.consume(
          queueName,
          (message) => {
            if (message) void handleJob(channel, message, i);
          },
          { noAck: false },
        );
      }
      console.log(
        ` [*] ${count} receivers waiting in ${queueName}. To exit press CTRL+C`,
      );
    },
  });
  connection.start();
  return connection;
}
