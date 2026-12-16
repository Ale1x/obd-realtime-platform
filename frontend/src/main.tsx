import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { LiveEnvelope, ObdSignals, ObdTelemetryPayload } from "@obd/shared";
import "./styles.css";

const wsUrl = import.meta.env.VITE_WS_URL ?? "ws://localhost:3000/ws";
type LiveMessage = LiveEnvelope<Record<string, unknown>>;
type DiagnosticSummary = {
  vin?: string;
  storedDtcs: string[];
  pendingDtcs: string[];
  permanentDtcs: string[];
  supportedPids: string[];
  udsItems: Array<{ did: string; name: string; value: string; error?: string }>;
  rawResponses: Array<{ request?: string; response?: string; responseId?: string }>;
};
type EgrAnalysis = {
  state: string;
  tone: "neutral" | "ok" | "warn" | "bad";
  notes: string[];
};
type RawCanFrame = {
  id: number;
  idHex: string;
  extended: boolean;
  rtr: boolean;
  data: string;
  receivedAt: string;
};
type RawCanStats = {
  total: number;
  uniqueIds: number;
  framesPerSecond: number;
  topIds: Array<{ idHex: string; count: number; sample: string }>;
};

const signalMeta: Array<{ key: keyof ObdSignals; label: string; unit: string; precision?: number }> = [
  { key: "rpm", label: "RPM", unit: "rpm" },
  { key: "speedKmh", label: "Speed", unit: "km/h" },
  { key: "throttlePct", label: "Throttle", unit: "%", precision: 1 },
  { key: "loadPct", label: "Load", unit: "%", precision: 1 },
  { key: "boostBar", label: "Boost", unit: "bar", precision: 2 },
  { key: "boostKpa", label: "Boost", unit: "kPa", precision: 1 },
  { key: "boostRatio", label: "Boost ratio", unit: "x", precision: 2 },
  { key: "fuelRailPressureKpa", label: "Fuel rail", unit: "kPa" },
  { key: "estimatedDieselFuelRateLh", label: "Fuel rate est.", unit: "L/h", precision: 2 },
  { key: "estimatedDieselInjectionMgStroke", label: "Injection est.", unit: "mg/str", precision: 2 },
  { key: "engineFuelRateLh", label: "Fuel rate ECU", unit: "L/h", precision: 2 },
  { key: "airMassPerStrokeMg", label: "Air / stroke", unit: "mg/str", precision: 1 },
  { key: "estimatedPowerKw", label: "Power est.", unit: "kW", precision: 1 },
  { key: "estimatedPowerHp", label: "Power est.", unit: "hp", precision: 1 },
  { key: "estimatedTorqueNm", label: "Torque est.", unit: "Nm", precision: 1 },
  { key: "coolantC", label: "Coolant", unit: "C" },
  { key: "voltage", label: "Voltage", unit: "V", precision: 2 },
  { key: "intakeTempC", label: "Intake temp", unit: "C" },
  { key: "intakePressureKpa", label: "Intake pressure", unit: "kPa" },
  { key: "mafGps", label: "MAF", unit: "g/s", precision: 2 },
  { key: "timingAdvanceDeg", label: "Timing advance", unit: "deg", precision: 1 },
  { key: "commandedEgrPct", label: "EGR commanded", unit: "%", precision: 1 },
  { key: "egrErrorPct", label: "EGR error", unit: "%", precision: 1 },
  { key: "fuelLevelPct", label: "Fuel", unit: "%", precision: 1 },
  { key: "runtimeSec", label: "Runtime", unit: "s" },
  { key: "distanceWithMilKm", label: "Distance MIL", unit: "km" },
  { key: "warmupsSinceClear", label: "Warmups", unit: "" },
  { key: "barometricKpa", label: "Barometric", unit: "kPa" },
  { key: "ambientTempC", label: "Ambient", unit: "C" },
  { key: "relativeThrottlePct", label: "Relative throttle", unit: "%", precision: 1 },
  { key: "acceleratorPedalDPct", label: "Pedal D", unit: "%", precision: 1 },
  { key: "acceleratorPedalEPct", label: "Pedal E", unit: "%", precision: 1 },
  { key: "commandedThrottlePct", label: "Throttle cmd", unit: "%", precision: 1 },
  { key: "oilTempC", label: "Oil temp", unit: "C" },
  { key: "distanceSinceClearKm", label: "Distance since clear", unit: "km" },
  { key: "speedPer1000RpmKmh", label: "Speed / 1000rpm", unit: "km/h", precision: 2 },
  { key: "lastZeroToHundredSec", label: "Last 0-100", unit: "s", precision: 2 },
  { key: "bestZeroToHundredSec", label: "Best 0-100", unit: "s", precision: 2 },
  { key: "lastEightyToOneTwentySec", label: "Last 80-120", unit: "s", precision: 2 },
  { key: "bestEightyToOneTwentySec", label: "Best 80-120", unit: "s", precision: 2 },
];

function App() {
  const [status, setStatus] = useState("connecting");
  const [message, setMessage] = useState<LiveEnvelope<ObdTelemetryPayload> | null>(null);
  const [events, setEvents] = useState<LiveMessage[]>([]);
  const [rawFrames, setRawFrames] = useState<RawCanFrame[]>([]);
  const [rawCounters, setRawCounters] = useState<Record<string, { count: number; sample: string }>>({});
  const [rawStartedAt, setRawStartedAt] = useState<number | null>(null);
  const [clock, setClock] = useState(Date.now());

  useEffect(() => {
    const socket = new WebSocket(wsUrl);

    socket.addEventListener("open", () => setStatus("live"));
    socket.addEventListener("close", () => setStatus("offline"));
    socket.addEventListener("error", () => setStatus("error"));
    socket.addEventListener("message", (event) => {
      const parsed = JSON.parse(event.data) as LiveMessage;
      if (parsed.type === "telemetry") {
        setMessage(parsed as unknown as LiveEnvelope<ObdTelemetryPayload>);
        return;
      }
      if (parsed.payload.schema === "obd.can_frame.v1") {
        const frame = parseRawCanFrame(parsed);
        if (frame) {
          setRawStartedAt((current) => current ?? Date.now());
          setRawFrames((current) => [frame, ...current].slice(0, 80));
          setRawCounters((current) => {
            const existing = current[frame.idHex] ?? { count: 0, sample: frame.data };
            return {
              ...current,
              [frame.idHex]: {
                count: existing.count + 1,
                sample: frame.data,
              },
            };
          });
        }
      }
      setEvents((current) => [parsed, ...current].slice(0, 80));
    });

    return () => socket.close();
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const signals = useMemo(() => message?.payload.signals ?? {}, [message]);
  const health = message?.payload.health ?? {};
  const packetAgeMs = message ? Math.max(0, clock - Date.parse(message.receivedAt)) : null;
  const diagnostic = useMemo(() => summarizeDiagnostics(events), [events]);
  const egrAnalysis = useMemo(() => analyzeEgr(signals), [signals]);
  const rawStats = useMemo(
    () => summarizeRawCan(rawCounters, rawStartedAt, clock),
    [rawCounters, rawStartedAt, clock],
  );
  const responseRate = health.txRequests
    ? Math.round(((health.obdResponses ?? 0) / health.txRequests) * 100)
    : undefined;

  return (
    <main>
      <header>
        <div>
          <h1>OBD Live</h1>
          <p>{message?.deviceId ?? "No device"}</p>
        </div>
        <span className={`status ${status}`}>{status}</span>
      </header>

      <section className="grid">
        <Metric label="RPM" value={signals.rpm} unit="rpm" />
        <Metric label="Speed" value={signals.speedKmh} unit="km/h" />
        <Metric label="Throttle" value={signals.throttlePct} unit="%" />
        <Metric label="Load" value={signals.loadPct} unit="%" />
        <Metric label="Boost" value={signals.boostBar} unit="bar" precision={2} />
        <Metric label="Fuel est." value={signals.estimatedDieselFuelRateLh} unit="L/h" precision={2} />
        <Metric label="Rail" value={signals.fuelRailPressureKpa} unit="kPa" />
        <Metric label="Power est." value={signals.estimatedPowerHp} unit="hp" precision={1} />
        <Metric label="Coolant" value={signals.coolantC} unit="C" />
        <Metric label="Voltage" value={signals.voltage} unit="V" precision={2} />
      </section>

      <section className="performance">
        <Panel title="Performance">
          <div className="performance-grid">
            <HealthItem label="Boost" value={formatWithUnit(signals.boostBar, "bar", 2)} />
            <HealthItem label="MAP / Baro" value={formatWithUnit(signals.boostRatio, "x", 2)} />
            <HealthItem label="Rail pressure" value={formatWithUnit(signals.fuelRailPressureKpa, "kPa")} />
            <HealthItem label="MAF" value={formatWithUnit(signals.mafGps, "g/s", 2)} />
            <HealthItem label="Air / stroke" value={formatWithUnit(signals.airMassPerStrokeMg, "mg/str", 1)} />
            <HealthItem label="Injection est." value={formatWithUnit(signals.estimatedDieselInjectionMgStroke, "mg/str", 2)} />
            <HealthItem label="Fuel rate est." value={formatWithUnit(signals.estimatedDieselFuelRateLh, "L/h", 2)} />
            <HealthItem label="ECU fuel rate" value={formatWithUnit(signals.engineFuelRateLh, "L/h", 2)} />
            <HealthItem label="Power est." value={formatWithUnit(signals.estimatedPowerHp, "hp", 1)} />
            <HealthItem label="Torque est." value={formatWithUnit(signals.estimatedTorqueNm, "Nm", 1)} />
            <HealthItem label="Pedal D/E" value={`${formatSignal(signals.acceleratorPedalDPct, 1)} / ${formatSignal(signals.acceleratorPedalEPct, 1)} %`} />
            <HealthItem label="EGR cmd/error" value={`${formatSignal(signals.commandedEgrPct, 1)} / ${formatSignal(signals.egrErrorPct, 1)} %`} />
            <HealthItem label="Speed / 1000rpm" value={formatWithUnit(signals.speedPer1000RpmKmh, "km/h", 2)} />
            <HealthItem label="Best 0-100" value={formatWithUnit(signals.bestZeroToHundredSec, "s", 2)} />
            <HealthItem label="Best 80-120" value={formatWithUnit(signals.bestEightyToOneTwentySec, "s", 2)} />
          </div>
        </Panel>
      </section>

      <section className="performance">
        <Panel title="EGR Analysis">
          <div className="analysis-grid">
            <HealthItem label="State" value={egrAnalysis.state} tone={egrAnalysis.tone} />
            <HealthItem label="Command" value={formatWithUnit(signals.commandedEgrPct, "%", 1)} />
            <HealthItem label="Error" value={formatWithUnit(signals.egrErrorPct, "%", 1)} tone={Math.abs(signals.egrErrorPct ?? 0) > 10 ? "warn" : "ok"} />
            <HealthItem label="MAF" value={formatWithUnit(signals.mafGps, "g/s", 2)} />
            <HealthItem label="Air / stroke" value={formatWithUnit(signals.airMassPerStrokeMg, "mg/str", 1)} />
            <HealthItem label="Boost" value={formatWithUnit(signals.boostBar, "bar", 2)} />
            <HealthItem label="MAP / Baro" value={formatWithUnit(signals.boostRatio, "x", 2)} />
            <HealthItem label="Load" value={formatWithUnit(signals.loadPct, "%", 1)} />
            <HealthItem label="Pedal" value={`${formatSignal(signals.acceleratorPedalDPct, 1)} / ${formatSignal(signals.acceleratorPedalEPct, 1)} %`} />
            <HealthItem label="Intake temp" value={formatWithUnit(signals.intakeTempC, "C")} />
          </div>
          <ul className="analysis-notes">
            {egrAnalysis.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Panel>
      </section>

      <section className="overview">
        <Panel title="Device Health">
          <div className="health-grid">
            <HealthItem label="Packet age" value={formatDuration(packetAgeMs)} tone={packetAgeMs !== null && packetAgeMs > 3000 ? "warn" : "ok"} />
            <HealthItem label="Last response" value={formatDuration(health.lastResponseAgeMs)} tone={health.lastResponseAgeMs && health.lastResponseAgeMs > 2000 ? "warn" : "ok"} />
            <HealthItem label="TX requests" value={formatNumber(health.txRequests)} />
            <HealthItem label="OBD responses" value={formatNumber(health.obdResponses)} />
            <HealthItem label="RX frames" value={formatNumber(health.rxFrames)} />
            <HealthItem label="TX failures" value={formatNumber(health.txFailures)} tone={health.txFailures ? "bad" : "ok"} />
            <HealthItem label="Response rate" value={responseRate === undefined ? "-" : `${responseRate}%`} tone={responseRate !== undefined && responseRate < 70 ? "warn" : "ok"} />
            <HealthItem label="Sequence" value={formatNumber(message?.payload.seq)} />
          </div>
        </Panel>

        <Panel title="Diagnostic Summary">
          <div className="diagnostic-grid">
            <HealthItem label="VIN" value={diagnostic.vin ?? "-"} />
            <HealthItem label="Stored DTCs" value={diagnostic.storedDtcs.length ? diagnostic.storedDtcs.join(", ") : "-"} tone={diagnostic.storedDtcs.length ? "bad" : "ok"} />
            <HealthItem label="Pending DTCs" value={diagnostic.pendingDtcs.length ? diagnostic.pendingDtcs.join(", ") : "-"} tone={diagnostic.pendingDtcs.length ? "warn" : "ok"} />
            <HealthItem label="Permanent DTCs" value={diagnostic.permanentDtcs.length ? diagnostic.permanentDtcs.join(", ") : "-"} tone={diagnostic.permanentDtcs.length ? "bad" : "ok"} />
          </div>
          <div className="pid-row">
            {diagnostic.supportedPids.slice(0, 28).map((pid) => (
              <span key={pid}>{pid}</span>
            ))}
          </div>
        </Panel>
      </section>

      <section className="table-section">
        <h2>Raw CAN</h2>
        <div className="raw-summary">
          <HealthItem label="Frames" value={formatNumber(rawStats.total)} />
          <HealthItem label="IDs" value={formatNumber(rawStats.uniqueIds)} />
          <HealthItem label="Rate" value={`${rawStats.framesPerSecond.toFixed(1)} fps`} />
          <HealthItem label="Mode" value={rawStats.total > 0 ? "sniffing" : "waiting"} tone={rawStats.total > 0 ? "ok" : "neutral"} />
        </div>
        <div className="raw-layout">
          <div>
            <h3>Top IDs</h3>
            <div className="raw-id-table">
              {rawStats.topIds.map((item) => (
                <div key={item.idHex}>
                  <strong>{item.idHex}</strong>
                  <span>{item.count}</span>
                  <code>{item.sample}</code>
                </div>
              ))}
            </div>
          </div>
          <div>
            <h3>Recent Frames</h3>
            <div className="raw-frame-table">
              {rawFrames.slice(0, 24).map((frame, index) => (
                <div key={`${frame.receivedAt}-${frame.idHex}-${index}`}>
                  <span>{frame.extended ? "EXT" : "STD"}</span>
                  <strong>{frame.idHex}</strong>
                  <code>{frame.data}</code>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="table-section">
        <h2>Signals</h2>
        <p className="section-note">
          Boost is derived from manifold pressure minus barometric pressure. Diesel fuel and injection values are estimates from MAF, not ECU injection quantity.
        </p>
        <div className="signal-table">
          {signalMeta.map((signal) => (
            <div key={signal.key} className={signals[signal.key] === undefined ? "muted-row" : ""}>
              <span>{signal.label}</span>
              <strong>{formatSignal(signals[signal.key], signal.precision)}</strong>
              <small>{signal.unit}</small>
            </div>
          ))}
        </div>
      </section>

      <section className="table-section">
        <h2>UDS Data</h2>
        {diagnostic.udsItems.length === 0 ? (
          <p>No UDS reads yet</p>
        ) : (
          <div className="uds-table">
            {diagnostic.udsItems.map((item) => (
              <div key={`${item.did}-${item.name}`}>
                <span>{item.did}</span>
                <strong>{item.name}</strong>
                <code className={item.error ? "error-text" : ""}>{item.error ?? item.value}</code>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="events">
        <h2>Recent Events</h2>
        {events.length === 0 ? (
          <p>No diagnostic events yet</p>
        ) : (
          <ol>
            {events.map((event) => (
              <li key={`${event.receivedAt}-${event.type}`}>
                <span>{event.type}</span>
                <strong>{event.deviceId}</strong>
                <code>{JSON.stringify(event.payload)}</code>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="panel">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Metric({
  label,
  value,
  unit,
  precision = 0,
}: {
  label: string;
  value?: number;
  unit: string;
  precision?: number;
}) {
  return (
    <article>
      <span>{label}</span>
      <strong>{formatSignal(value, precision)}</strong>
      <small>{unit}</small>
    </article>
  );
}

function HealthItem({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: string;
  tone?: "neutral" | "ok" | "warn" | "bad";
}) {
  return (
    <div className={`health-item ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function summarizeDiagnostics(events: LiveMessage[]): DiagnosticSummary {
  const summary: DiagnosticSummary = {
    storedDtcs: [],
    pendingDtcs: [],
    permanentDtcs: [],
    supportedPids: [],
    udsItems: [],
    rawResponses: [],
  };

  for (const event of [...events].reverse()) {
    const payload = event.payload;
    const kind = stringValue(payload.kind);
    if (kind === "scan-obd") {
      summary.vin = stringValue(payload.vin) ?? summary.vin;
      summary.supportedPids = stringArray(payload.supportedPids) ?? summary.supportedPids;
      summary.storedDtcs = stringArray(payload.storedDtcs) ?? summary.storedDtcs;
      summary.pendingDtcs = stringArray(payload.pendingDtcs) ?? summary.pendingDtcs;
      summary.permanentDtcs = stringArray(payload.permanentDtcs) ?? summary.permanentDtcs;
    }
    if (kind === "obd-request") {
      summary.rawResponses.unshift({
        request: stringValue(payload.request),
        response: stringValue(payload.response),
        responseId: stringValue(payload.responseId),
      });
    }
    if (payload.schema === "obd.uds_read_did.v1") {
      summary.udsItems.unshift({
        did: stringValue(payload.did) ?? "-",
        name: "readDataByIdentifier",
        value: stringValue(payload.ascii) || stringValue(payload.data) || "-",
      });
      if (stringValue(payload.did) === "F190") {
        summary.vin = stringValue(payload.ascii) ?? summary.vin;
      }
    }
    if (payload.schema === "obd.uds_common_scan.v1" && Array.isArray(payload.items)) {
      for (const item of payload.items as Array<Record<string, unknown>>) {
        const did = stringValue(item.did) ?? "-";
        const name = stringValue(item.name) ?? "unknown";
        const error = stringValue(item.error);
        const value = stringValue(item.ascii) || stringValue(item.data) || "-";
        summary.udsItems.unshift({ did, name, value, error });
        if (did === "F190" && !error) {
          summary.vin = value;
        }
      }
    }
  }

  summary.udsItems = summary.udsItems.slice(0, 16);
  summary.rawResponses = summary.rawResponses.slice(0, 8);
  return summary;
}

function parseRawCanFrame(message: LiveMessage): RawCanFrame | null {
  const id = typeof message.payload.id === "number" ? message.payload.id : undefined;
  const data = stringValue(message.payload.data);
  if (id === undefined || data === undefined) {
    return null;
  }
  return {
    id,
    idHex: id.toString(16).toUpperCase(),
    extended: Boolean(message.payload.extended),
    rtr: Boolean(message.payload.rtr),
    data,
    receivedAt: message.receivedAt,
  };
}

function summarizeRawCan(
  counters: Record<string, { count: number; sample: string }>,
  startedAt: number | null,
  now: number,
): RawCanStats {
  const items = Object.entries(counters)
    .map(([idHex, value]) => ({ idHex, count: value.count, sample: value.sample }))
    .sort((a, b) => b.count - a.count);
  const total = items.reduce((sum, item) => sum + item.count, 0);
  const elapsedSeconds = startedAt ? Math.max(1, (now - startedAt) / 1000) : 1;
  return {
    total,
    uniqueIds: items.length,
    framesPerSecond: total / elapsedSeconds,
    topIds: items.slice(0, 12),
  };
}

function analyzeEgr(signals: ObdSignals): EgrAnalysis {
  const command = signals.commandedEgrPct;
  const error = signals.egrErrorPct;
  const load = signals.loadPct;
  const pedal = Math.max(signals.acceleratorPedalDPct ?? 0, signals.acceleratorPedalEPct ?? 0);
  const maf = signals.mafGps;
  const boost = signals.boostBar;
  const notes: string[] = [];

  if (command === undefined && error === undefined) {
    return {
      state: "No EGR PID",
      tone: "neutral",
      notes: ["ECU is not publishing EGR command/error yet."],
    };
  }

  const underLoad = (load ?? 0) > 45 || pedal > 35 || (boost ?? 0) > 0.25;
  let state = "EGR inactive";
  let tone: EgrAnalysis["tone"] = "ok";

  if ((command ?? 0) > 5) {
    state = "EGR active";
  }
  if (underLoad && (command ?? 0) <= 5) {
    state = "Closed under load";
  }
  if (Math.abs(error ?? 0) > 10) {
    state = "Flow mismatch";
    tone = "warn";
    notes.push("EGR error is high: compare MAF and boost under steady load.");
  }
  if ((command ?? 0) > 20 && underLoad) {
    tone = "warn";
    notes.push("EGR is commanded open while load/pedal is elevated.");
  }
  if ((command ?? 0) <= 5 && underLoad) {
    notes.push("EGR closure under load is expected on many diesel calibrations.");
  }
  if (maf !== undefined && maf < 5 && underLoad) {
    tone = "warn";
    notes.push("MAF looks low for the requested load; check intake/EGR behavior with a road pull.");
  }
  if (notes.length === 0) {
    notes.push("No obvious EGR anomaly from the current live values.");
  }

  return { state, tone, notes };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
}

function formatSignal(value: number | undefined, precision = 0) {
  return value === undefined ? "-" : value.toFixed(precision);
}

function formatNumber(value: number | undefined) {
  return value === undefined ? "-" : String(value);
}

function formatWithUnit(value: number | undefined, unit: string, precision = 0) {
  return value === undefined ? "-" : `${value.toFixed(precision)} ${unit}`.trim();
}

function formatDuration(valueMs: number | undefined | null) {
  if (valueMs === undefined || valueMs === null) {
    return "-";
  }
  if (valueMs < 1000) {
    return `${Math.round(valueMs)} ms`;
  }
  return `${(valueMs / 1000).toFixed(1)} s`;
}

createRoot(document.getElementById("root")!).render(<App />);
