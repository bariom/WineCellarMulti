import { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import "./TimeSeriesChart.css";
import { useChartReveal } from "./chartMotion";

export type TimeSeriesPoint = {
  timestampMs: number;
  value: number;
  tone?: "default" | "ai" | "manual" | "imported" | "shared" | "purchase";
};

type TimeSeriesChartProps = {
  points: TimeSeriesPoint[];
  secondaryPoints?: TimeSeriesPoint[];
  ariaLabel: string;
  locale: "it" | "en";
  currency?: string;
  height?: number;
  mobileHeight?: number;
  primaryLabel?: string;
  secondaryLabel?: string;
  timeUnit?: "day" | "week" | "month";
  compact?: boolean;
  /** Bottles in and out per day, drawn as bars in a strip at the bottom of the plot. */
  bars?: TimeSeriesBar[];
  barsLabel?: string;
};

export type TimeSeriesBar = { timestampMs: number; added: number; removed: number };

const dayKey = (timestampMs: number) => new Date(timestampMs).toDateString();

function resolvedColor(host: HTMLElement, value: string, fallback: string) {
  const probe = document.createElement("span");
  probe.style.color = value;
  probe.style.display = "none";
  host.appendChild(probe);
  const color = getComputedStyle(probe).color || fallback;
  probe.remove();
  return color;
}

export default function TimeSeriesChart({
  points,
  secondaryPoints = [],
  ariaLabel,
  locale,
  currency = "",
  height = 190,
  mobileHeight,
  primaryLabel,
  secondaryLabel,
  timeUnit = "day",
  compact = false,
  bars = [],
  barsLabel = "",
}: TimeSeriesChartProps) {
  const chartHostRef = useRef<HTMLDivElement | null>(null);
  const [isMobileViewport, setIsMobileViewport] = useState(() => window.matchMedia("(max-width: 640px)").matches);
  const chartHeight = isMobileViewport && mobileHeight ? mobileHeight : height;
  // Callers often prepare chart points inline. Keep the chart mounted when that
  // creates a new array with the same values, otherwise uPlot is destroyed and
  // recreated on every parent render (a visible flash on the sales dashboard).
  const secondaryPointsKey = secondaryPoints.map((point) => `${point.timestampMs}:${point.value}`).join("|");
  const pointsKey = [
    points.map((point) => `${point.timestampMs}:${point.value}:${point.tone || "default"}`).join("|"),
    secondaryPointsKey,
  ].join("::");
  const barsKey = bars.map((bar) => `${bar.timestampMs}:${bar.added}:${bar.removed}`).join("|");
  useChartReveal(chartHostRef, pointsKey);
  const chartPoints = useMemo(() => {
    const byTimestamp = new Map<number, TimeSeriesPoint>();
    points.forEach((point) => {
      const existing = byTimestamp.get(point.timestampMs);
      if (existing) {
        existing.value += point.value;
        return;
      }
      byTimestamp.set(point.timestampMs, { ...point });
    });
    return [...byTimestamp.values()].sort((first, second) => first.timestampMs - second.timestampMs);
  }, [pointsKey]);
  const chartSecondaryPoints = useMemo(() => {
    const byTimestamp = new Map<number, number>();
    secondaryPoints.forEach((point) => byTimestamp.set(point.timestampMs, point.value));
    return [...byTimestamp.entries()]
      .map(([timestampMs, value]) => ({ timestampMs, value }))
      .sort((first, second) => first.timestampMs - second.timestampMs);
  }, [secondaryPointsKey]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 640px)");
    const updateViewport = () => setIsMobileViewport(media.matches);
    updateViewport();
    media.addEventListener("change", updateViewport);
    return () => media.removeEventListener("change", updateViewport);
  }, []);

  useEffect(() => {
    const chartHost = chartHostRef.current;
    if (!chartHost || !chartPoints.length) return;

    const styles = getComputedStyle(chartHost);
    const textColor = styles.getPropertyValue("--text-muted").trim() || "#66716b";
    const borderColor = styles.getPropertyValue("--border").trim() || "#d9d5c8";
    const lineColor = resolvedColor(chartHost, "var(--primary)", "#386d5a");
    const secondaryLineColor = resolvedColor(chartHost, "color-mix(in srgb, var(--accent) 72%, var(--text-muted))", "#aa8a54");
    const fillColor = resolvedColor(chartHost, "color-mix(in srgb, var(--primary) 12%, transparent)", "rgba(56, 109, 90, 0.12)");
    const surfaceColor = resolvedColor(chartHost, "var(--surface)", "#ffffff");
    const pointColors = {
      default: resolvedColor(chartHost, "var(--accent)", "#a88538"),
      ai: resolvedColor(chartHost, "var(--danger)", "#b54155"),
      manual: resolvedColor(chartHost, "var(--drink-ideal)", "#3f8d72"),
      imported: resolvedColor(chartHost, "var(--primary)", "#386d5a"),
      shared: resolvedColor(chartHost, "var(--accent)", "#a88538"),
      purchase: resolvedColor(chartHost, "var(--primary)", "#386d5a"),
    };
    const timestamps = chartPoints.map((point) => point.timestampMs / 1000);
    const values = chartPoints.map((point) => point.value);
    const barColors = {
      added: resolvedColor(chartHost, "var(--primary)", "#386d5a"),
      removed: resolvedColor(chartHost, "var(--danger)", "#b54155"),
    };
    const barsByDay = new Map(bars.map((bar) => [dayKey(bar.timestampMs), bar]));
    const maxBar = Math.max(1, ...bars.map((bar) => Math.max(bar.added, bar.removed)));
    const secondaryByTimestamp = new Map(chartSecondaryPoints.map((point) => [point.timestampMs, point.value]));
    const secondaryValues = chartPoints.map((point) => secondaryByTimestamp.get(point.timestampMs) ?? null);
    const dateLocale = locale === "it" ? "it-CH" : "en-GB";
    const dateFormat = new Intl.DateTimeFormat(dateLocale, timeUnit === "month"
      ? { month: "short", year: "2-digit" }
      : { day: "2-digit", month: "short" });
    const tooltipDateFormat = new Intl.DateTimeFormat(dateLocale, timeUnit === "month"
      ? { month: "long", year: "numeric" }
      : { day: "2-digit", month: "short", year: "numeric" });
    // Use actual observation dates and remove labels that render identically.
    // This keeps same-day measurements and narrow mobile charts readable.
    const tickCount = Math.min(timestamps.length, chartHost.clientWidth < 420 ? 4 : 6);
    const candidateSplits = Array.from({ length: tickCount }, (_, index) => {
      const pointIndex = tickCount === 1 ? 0 : Math.round((index * (timestamps.length - 1)) / (tickCount - 1));
      return timestamps[pointIndex];
    }).filter((timestamp, index, all) => {
      if (index > 0 && timestamp === all[index - 1]) return false;
      const label = dateFormat.format(new Date(timestamp * 1000));
      return !all.slice(0, index).some((previous) => dateFormat.format(new Date(previous * 1000)) === label);
    });
    // Dates a day or two apart at the end of a long range would print on top of each other:
    // keep labels at least ~56px apart, preferring the latest date over the one before it.
    const span = timestamps.length > 1 ? timestamps[timestamps.length - 1] - timestamps[0] : 0;
    const minGap = span * (56 / Math.max(chartHost.clientWidth - 70, 120));
    const xAxisSplits = candidateSplits.reduce<number[]>((kept, timestamp, index) => {
      const previous = kept[kept.length - 1];
      if (previous === undefined || timestamp - previous >= minGap) return [...kept, timestamp];
      if (index === candidateSplits.length - 1 && kept.length > 1) return [...kept.slice(0, -1), timestamp];
      return kept;
    }, []);
    // Whole francs hide small moves (39.40 and 39.60 both read "40"): the axis shows cents
    // whenever its ticks are less than a franc apart, and values keep their cents.
    const valueSpan = values.length ? Math.max(...values) - Math.min(...values) : 0;
    const hasCents = values.some((value) => Math.round(value * 100) % 100 !== 0);
    const narrowAxis = valueSpan < 10;
    const wholeFormat = new Intl.NumberFormat(dateLocale, { maximumFractionDigits: 0 });
    const centFormat = new Intl.NumberFormat(dateLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const pointFormat = new Intl.NumberFormat(dateLocale, { minimumFractionDigits: hasCents ? 2 : 0, maximumFractionDigits: 2 });
    const splinePath = uPlot.paths.spline?.();
    const data: uPlot.AlignedData = chartSecondaryPoints.length
      ? [timestamps, values, secondaryValues]
      : [timestamps, values];
    const tooltip = document.createElement("div");
    tooltip.className = "time-series-tooltip";
    tooltip.setAttribute("role", "status");
    tooltip.setAttribute("aria-live", "polite");
    const tooltipDate = document.createElement("span");
    const tooltipPrimary = document.createElement("span");
    const tooltipPrimaryLabel = document.createElement("span");
    const tooltipPrimaryValue = document.createElement("strong");
    tooltipPrimary.append(tooltipPrimaryLabel, tooltipPrimaryValue);
    const tooltipSecondary = document.createElement("span");
    const tooltipSecondaryLabel = document.createElement("span");
    const tooltipSecondaryValue = document.createElement("strong");
    tooltipSecondary.append(tooltipSecondaryLabel, tooltipSecondaryValue);
    const tooltipBars = document.createElement("span");
    const tooltipBarsLabel = document.createElement("span");
    const tooltipBarsValue = document.createElement("strong");
    tooltipBars.append(tooltipBarsLabel, tooltipBarsValue);
    tooltip.append(tooltipDate, tooltipPrimary);
    if (chartSecondaryPoints.length) tooltip.append(tooltipSecondary);
    if (bars.length) tooltip.append(tooltipBars);
    const options: uPlot.Options = {
      width: Math.floor(chartHost.clientWidth) || 520,
      height: chartHeight,
      // Room on the right for the last date label, which is centred on the last point.
      padding: [12, compact ? 30 : 22, 2, 4],
      scales: {
        x: { time: true },
        // With bars, lift the line into the top ~70% so the bottom strip stays free for them.
        y: bars.length
          ? { range: (_chart, min, max) => { const spread = max - min || Math.abs(max) * 0.05 || 1; return [min - spread * 0.5, max + spread * 0.08]; } }
          : { auto: true },
      },
      axes: [
        {
          stroke: textColor,
          font: "600 10px system-ui, -apple-system, sans-serif",
          size: 30,
          gap: 7,
          splits: xAxisSplits,
          grid: { show: false },
          ticks: { stroke: borderColor, width: 1, size: 4 },
          values: (_chart, ticks) => ticks.map((value) => dateFormat.format(new Date(value * 1000))),
        },
        {
          side: 3,
          stroke: textColor,
          font: "600 10px system-ui, -apple-system, sans-serif",
          size: narrowAxis ? 66 : 52,
          gap: 7,
          grid: { stroke: borderColor, width: 1 },
          ticks: { stroke: borderColor, width: 1, size: 4 },
          values: (_chart, ticks) => {
            const step = ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : 1;
            const format = step < 1 ? centFormat : wholeFormat;
            return ticks.map((value) => `${currency} ${format.format(value)}`.trim());
          },
        },
      ],
      series: [
        {},
        {
          label: primaryLabel || ariaLabel,
          stroke: lineColor,
          fill: fillColor,
          width: 2.5,
          paths: compact ? uPlot.paths.linear!() : splinePath,
          points: { show: false },
          value: (_chart, value) => value === null || value === undefined ? "—" : `${currency} ${pointFormat.format(Number(value))}`.trim(),
        },
        ...(chartSecondaryPoints.length ? [{
          label: secondaryLabel || (locale === "it" ? "Media mobile" : "Moving average"),
          stroke: secondaryLineColor,
          width: 1.5,
          dash: [8, 6],
          points: { show: false },
          value: (_chart: uPlot, value: number) => `${currency} ${pointFormat.format(value)}`.trim(),
        }] : []),
      ],
      legend: { show: false },
      cursor: { show: true, drag: { x: false, y: false, setScale: false }, points: { size: 7 } },
      hooks: {
        init: [(chart) => chart.over.appendChild(tooltip)],
        setCursor: [
          (chart) => {
            const index = chart.cursor.idx;
            if (index === null || index === undefined || index < 0) {
              tooltip.classList.remove("visible");
              return;
            }
            const formattedDate = tooltipDateFormat.format(new Date(timestamps[index] * 1000));
            tooltipDate.textContent = timeUnit === "week"
              ? `${locale === "it" ? "Settimana del" : "Week of"} ${formattedDate}`
              : formattedDate;
            tooltipPrimaryLabel.textContent = primaryLabel || (compact ? ariaLabel : locale === "it" ? "Ricavi" : "Revenue");
            tooltipPrimaryValue.textContent = `${currency} ${pointFormat.format(values[index])}`.trim();
            if (chartSecondaryPoints.length) {
              tooltipSecondaryLabel.textContent = secondaryLabel || (locale === "it" ? "Media mobile" : "Moving average");
              const secondaryValue = secondaryValues[index];
              tooltipSecondaryValue.textContent = secondaryValue === null ? "—" : `${currency} ${pointFormat.format(secondaryValue)}`.trim();
            }
            if (bars.length) {
              const bar = barsByDay.get(dayKey(timestamps[index] * 1000));
              tooltipBars.hidden = !bar;
              tooltipBarsLabel.textContent = barsLabel;
              tooltipBarsValue.textContent = bar ? [bar.added ? `+${bar.added}` : "", bar.removed ? `−${bar.removed}` : ""].filter(Boolean).join(" · ") : "";
            }
            const left = chart.valToPos(timestamps[index], "x");
            const top = chart.valToPos(Math.max(values[index], secondaryValues[index] ?? values[index]), "y");
            const hostBounds = chartHost.getBoundingClientRect();
            const plotBounds = chart.over.getBoundingClientRect();
            // The host clips its contents; constrain the measured tooltip to it,
            // translating host bounds into the plot's positioning coordinates.
            const inset = 4;
            tooltip.style.maxWidth = `${Math.max(0, chartHost.clientWidth - inset * 2)}px`;
            const minLeft = hostBounds.left - plotBounds.left + inset;
            const minTop = hostBounds.top - plotBounds.top + inset;
            const maxLeft = minLeft + chartHost.clientWidth - inset * 2 - tooltip.offsetWidth;
            const maxTop = minTop + chartHost.clientHeight - inset * 2 - tooltip.offsetHeight;
            const above = top - tooltip.offsetHeight - 10;
            const preferredTop = above >= minTop ? above : top + 10;
            tooltip.style.left = `${Math.max(minLeft, Math.min(maxLeft, left - tooltip.offsetWidth / 2))}px`;
            tooltip.style.top = `${Math.max(minTop, Math.min(maxTop, preferredTop))}px`;
            tooltip.classList.add("visible");
          },
        ],
        draw: [
          (chart) => {
            const ratio = window.devicePixelRatio || 1;
            const context = chart.ctx;
            context.save();
            if (bars.length) {
              // The strip: a baseline in the bottom quarter, bottles in above it, bottles out below.
              const stripHeight = chart.bbox.height * 0.24;
              const baseline = chart.bbox.top + chart.bbox.height - stripHeight / 2;
              const scale = (stripHeight / 2 - 2 * ratio) / maxBar;
              const barWidth = 6 * ratio;
              context.strokeStyle = borderColor;
              context.lineWidth = ratio;
              context.beginPath();
              context.moveTo(chart.bbox.left, baseline);
              context.lineTo(chart.bbox.left + chart.bbox.width, baseline);
              context.stroke();
              context.font = `700 ${9 * ratio}px system-ui, -apple-system, sans-serif`;
              context.textAlign = "center";
              let lastLabelX = -Infinity;
              bars.forEach((bar) => {
                const x = chart.valToPos(bar.timestampMs / 1000, "x", true);
                if (x < chart.bbox.left || x > chart.bbox.left + chart.bbox.width) return;
                const labelled = x - lastLabelX >= 16 * ratio;
                if (bar.added) {
                  const h = Math.max(2 * ratio, bar.added * scale);
                  context.fillStyle = barColors.added;
                  context.fillRect(x - barWidth / 2, baseline - h, barWidth, h);
                  if (labelled) { context.textBaseline = "bottom"; context.fillText(`+${bar.added}`, x, baseline - h - ratio); }
                }
                if (bar.removed) {
                  const h = Math.max(2 * ratio, bar.removed * scale);
                  context.fillStyle = barColors.removed;
                  context.fillRect(x - barWidth / 2, baseline, barWidth, h);
                  if (labelled) { context.textBaseline = "top"; context.fillText(`−${bar.removed}`, x, baseline + h + ratio); }
                }
                if (labelled) lastLabelX = x;
              });
            }
            chartPoints.forEach((point, index) => {
              const x = chart.valToPos(timestamps[index], "x", true);
              const y = chart.valToPos(point.value, "y", true);
              const color = pointColors[point.tone || "default"];
              context.beginPath();
              context.arc(x, y, 4.6 * ratio, 0, Math.PI * 2);
              context.fillStyle = surfaceColor;
              context.fill();
              context.lineWidth = 1.5 * ratio;
              context.strokeStyle = color;
              context.stroke();
              context.beginPath();
              context.arc(x, y, 2.2 * ratio, 0, Math.PI * 2);
              context.fillStyle = color;
              context.fill();
            });
            context.restore();
          },
        ],
      },
    };

    const chart = new uPlot(options, data, chartHost);
    let keyboardIndex = chartPoints.length - 1;
    const handleKeyboard = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      keyboardIndex = Math.max(0, Math.min(chartPoints.length - 1, keyboardIndex + (event.key === "ArrowRight" ? 1 : -1)));
      chart.setCursor({
        left: chart.valToPos(timestamps[keyboardIndex], "x"),
        top: chart.valToPos(values[keyboardIndex], "y"),
      });
    };
    chartHost.addEventListener("keydown", handleKeyboard);
    let resizeFrame = 0;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      if (!width || width === chart.width) return;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => chart.setSize({ width, height: chartHeight }));
    });
    observer.observe(chartHost);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(resizeFrame);
      chartHost.removeEventListener("keydown", handleKeyboard);
      chart.destroy();
    };
  }, [ariaLabel, barsKey, barsLabel, chartHeight, chartPoints, chartSecondaryPoints, compact, currency, locale, pointsKey, primaryLabel, secondaryLabel, timeUnit]);

  return <div className="time-series-chart" ref={chartHostRef} role="img" aria-label={`${ariaLabel}. ${locale === "it" ? "Usa le frecce sinistra e destra per esplorare i valori." : "Use the left and right arrow keys to explore values."}`} tabIndex={0} />;
}
