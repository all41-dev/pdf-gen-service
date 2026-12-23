import { createPdfClient } from '../amqp/send';
import { createApp } from './app';

export async function startServer() {
  // Starts without waiting for RabbitMQ: /generate answers 503 until it is connected
  const pdfClient = createPdfClient();
  pdfClient.start();
  const app = createApp({
    requestPdf: pdfClient.requestPdf,
    apiKey: process.env.API_KEY as string,
  });
  const port = Number(process.env.PORT ?? 3100);
  app.listen(port, () =>
    console.log(`Server is running on http://localhost:${port}`),
  );
}
