import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { envDetector } from "@opentelemetry/resources";

import { createOtlpLogProcessor, setupOtlpLogs } from "./otel-logs";

let sdk: NodeSDK | undefined;

export function setupNodeTelemetry(): void {
  if (sdk) return;

  // Use one provider family, shared resource metadata, and the SDK's OTLP environment
  // configuration. The explicit processor keeps console redaction and export suppression.
  sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? "project-manager",
    resourceDetectors: [envDetector],
    // The previous integration had no metric readers configured.
    metricReaders: [],
    instrumentations: [new UndiciInstrumentation()],
    logRecordProcessors: [createOtlpLogProcessor()],
  });
  sdk.start();
  setupOtlpLogs();

  const shutdown = (): void => {
    void sdk?.shutdown().catch(() => undefined);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
