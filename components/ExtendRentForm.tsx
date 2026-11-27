"use client";

import { useActionState, useState } from "react";
import { extendRental, type ExtendState } from "@/app/actions/rentals";
import {
  DURATION_LABELS,
  DURATION_TYPES,
  durationHours,
  formatDurationHours,
  type DurationType,
} from "@/lib/rental";

const initialState: ExtendState = {};

const MYT_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kuala_Lumpur",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatMyt(date: Date) {
  const parts = MYT_FORMAT.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("day")} ${get("month")} ${get("year")}, ${hour}:${get("minute")}`;
}

function startingMode(prices: Record<DurationType, number>): DurationType | "custom" {
  const order: DurationType[] = ["day", "3h", "week", "month"];
  return order.find((type) => prices[type] > 0) ?? "custom";
}

export default function ExtendRentForm({
  rentalId,
  productName,
  customerName,
  baseEndAt,
  currentPrice,
  prices,
  accountExpiry,
}: {
  rentalId: number;
  productName: string;
  customerName: string;
  baseEndAt: string;
  currentPrice: number;
  prices: Record<DurationType, number>;
  accountExpiry: string | null;
}) {
  const [state, formAction, pending] = useActionState(extendRental, initialState);
  const firstMode = startingMode(prices);
  const [mode, setMode] = useState<DurationType | "custom">(firstMode);
  const [hoursInput, setHoursInput] = useState("12");
  const [priceInput, setPriceInput] = useState(
    firstMode === "custom" ? "" : prices[firstMode].toFixed(2),
  );

  const base = new Date(baseEndAt);
  const hours = mode === "custom" ? Number(hoursInput) : durationHours(mode);
  const validHours = Number.isFinite(hours) && hours > 0;
  const newEnd = validHours ? new Date(base.getTime() + hours * 60 * 60 * 1000) : null;
  const price = Number(priceInput);
  const validPrice = priceInput.trim() !== "" && Number.isFinite(price) && price >= 0;
  const expiry = accountExpiry ? new Date(accountExpiry) : null;
  const expiryClash = newEnd && expiry ? newEnd.getTime() > expiry.getTime() : false;

  function pickPreset(type: DurationType) {
    setMode(type);
    setPriceInput(prices[type].toFixed(2));
  }

  function pickCustom() {
    setMode("custom");
  }

  return (
    <>
      {state.error && (
        <div className="sb-alert sb-alert-danger mb-4 p-2 small" role="alert">
          <span>{state.error}</span>
        </div>
      )}

      <form action={formAction}>
        <input type="hidden" name="id" value={rentalId} />

        <div className="p-3 bg-light border rounded mb-4">
          <div className="d-flex justify-content-between align-items-center gap-2">
            <span className="small fw-semibold text-dark">{productName}</span>
            <span className="sb-badge sb-badge-neutral">{customerName}</span>
          </div>
          <div className="small text-muted mt-1">
            Now ends {formatMyt(base)} · paid so far RM {currentPrice.toFixed(2)}
          </div>
        </div>

        <div className="sb-form-group">
          <span className="sb-label d-block">Time to add</span>
          <div className="row g-2">
            {DURATION_TYPES.map((type) => (
              <div className="col-6" key={type}>
                <label
                  className="sb-card p-3 d-block mb-0 h-100"
                  style={{
                    cursor: prices[type] > 0 ? "pointer" : "not-allowed",
                    opacity: prices[type] > 0 ? 1 : 0.55,
                    borderColor:
                      mode === type ? "var(--sb-border-focus)" : "var(--sb-border)",
                  }}
                >
                  <div className="d-flex align-items-center gap-2">
                    <input
                      type="radio"
                      name="extend_type"
                      value={type}
                      checked={mode === type}
                      disabled={prices[type] <= 0}
                      onChange={() => pickPreset(type)}
                      className="form-check-input mt-0"
                    />
                    <div>
                      <div className="fw-semibold text-dark">{DURATION_LABELS[type]}</div>
                      <div className="small text-muted tabular">
                        {prices[type] > 0 ? `RM ${prices[type].toFixed(2)}` : "Not priced"}
                      </div>
                    </div>
                  </div>
                </label>
              </div>
            ))}

            <div className="col-6">
              <label
                className="sb-card p-3 d-block mb-0 h-100"
                style={{
                  cursor: "pointer",
                  borderColor: mode === "custom" ? "var(--sb-border-focus)" : "var(--sb-border)",
                }}
              >
                <div className="d-flex align-items-center gap-2">
                  <input
                    type="radio"
                    name="extend_type"
                    value="custom"
                    checked={mode === "custom"}
                    onChange={pickCustom}
                    className="form-check-input mt-0"
                  />
                  <div>
                    <div className="fw-semibold text-dark">Custom hours</div>
                    <div className="small text-muted">Any amount of time</div>
                  </div>
                </div>
              </label>
            </div>
          </div>
        </div>

        {mode === "custom" && (
          <div className="sb-form-group">
            <label htmlFor="custom_hours" className="sb-label">
              Hours to add
            </label>
            <input
              type="number"
              name="custom_hours"
              id="custom_hours"
              className="sb-input tabular"
              value={hoursInput}
              onChange={(event) => setHoursInput(event.target.value)}
              min="1"
              max="8760"
              step="1"
              required
            />
            <div className="sb-input-hint">
              {validHours ? `That is ${formatDurationHours(hours)} of extra time.` : "Enter at least 1 hour."}
            </div>
          </div>
        )}

        <div className="sb-form-group">
          <label htmlFor="price" className="sb-label">
            Price for the added time (RM)
          </label>
          <input
            type="number"
            step="0.01"
            min="0"
            name="price"
            id="price"
            className="sb-input tabular"
            value={priceInput}
            onChange={(event) => setPriceInput(event.target.value)}
            required
          />
          <div className="sb-input-hint">
            Filled from the duration price. Change it if you charge something else.
          </div>
        </div>

        <div className="p-3 bg-light border rounded mb-4">
          <div className="d-flex justify-content-between align-items-center mb-2">
            <span className="small text-muted">Current end</span>
            <span className="tabular small text-dark">{formatMyt(base)}</span>
          </div>
          <div className="d-flex justify-content-between align-items-center mb-2">
            <span className="small text-muted">Time added</span>
            <span className="tabular small text-dark">
              {validHours ? `+${formatDurationHours(hours)}` : "-"}
            </span>
          </div>
          <div className="d-flex justify-content-between align-items-center border-top pt-2">
            <span className="fw-semibold text-dark">New end</span>
            <span className="fs-5 fw-bold text-dark tabular">
              {newEnd ? formatMyt(newEnd) : "-"}
            </span>
          </div>
          <div className="d-flex justify-content-between align-items-center mt-2">
            <span className="small text-muted">Charge now</span>
            <span className="fs-5 fw-bold text-success tabular">
              RM {validPrice ? price.toFixed(2) : "0.00"}
            </span>
          </div>
          <div className="small text-muted mt-2">
            Added time starts from the current end date, not from now.
          </div>
          {expiryClash && (
            <div className="small text-danger mt-2">
              This passes the account expiry on {formatMyt(expiry as Date)}. Update the account
              expiry before extending this far.
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={pending || !validHours || !validPrice || expiryClash}
          className="sb-btn sb-btn-primary w-100 sb-btn-lg"
        >
          {pending
            ? "Extending..."
            : validHours
              ? `Add ${formatDurationHours(hours)}`
              : "Add time"}
        </button>
      </form>
    </>
  );
}
