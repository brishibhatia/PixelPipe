import React, { useEffect, useRef, useState } from 'react';
import { Activity, Box, Check, ChevronDown, Clock3, Image, TriangleAlert, X, Zap } from './icons.jsx';

export const operations = { resize: 'Resize', compress: 'Compress', convert: 'Convert format', crop: 'Crop', thumbnail: 'Thumbnail', quality: 'Adjust quality' };
export const prices = { resize: 2, compress: 1, convert: 2, crop: 2, thumbnail: 1, quality: 1 };
export const number = value => Intl.NumberFormat().format(value ?? 0);
export const time = value => value ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
export const stages = { QUEUED: 'Queued', PROCESSING: 'Processing', COMPLETED: 'Completed', FAILED: 'Failed' };

export function Status({ status }) {
  return <span className={`status ${status.toLowerCase()}`}><i />{stages[status]}</span>;
}

export function PageTitle({ title, description, children }) {
  return <div className="page-title"><div><h1>{title}</h1><p>{description}</p></div>{children && <div className="title-actions">{children}</div>}</div>;
}

export function PanelTitle({ title, description, children }) {
  return <header className="panel-title"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{children}</header>;
}

export function DataTable({ columns, rows, empty = 'No activity yet.' }) {
  return <div className="table-scroll"><table><thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
    <tbody>{rows.length ? rows.map(([id, ...cells]) => <tr key={id}>{cells.map((cell, index) => <td key={index}>{cell}</td>)}</tr>)
      : <tr><td className="empty-table" colSpan={columns.length}>{empty}</td></tr>}</tbody></table></div>;
}

export function FileName({ name }) {
  return <span className="file-name"><span className="file-icon"><Image size={15} /></span><strong>{name}</strong></span>;
}

export function Select({ children, ...props }) {
  return <span className="select"><select {...props}>{children}</select><ChevronDown size={15} /></span>;
}

const cards = [
  ['totalRequests', 'API requests', Activity, 'indigo'],
  ['completed', 'Images processed', Image, 'teal'],
  ['consumed', 'Credits consumed', Zap, 'amber'],
  ['available', 'Credits remaining', Box, 'violet'],
  ['failedRequests', 'Failed requests', TriangleAlert, 'rose'],
];

function AnimatedNumber({ value }) {
  const [display, setDisplay] = useState(value);
  const previous = useRef(value);
  useEffect(() => {
    const from = previous.current;
    if (from === value || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      previous.current = value;
      setDisplay(value);
      return;
    }
    let id;
    const start = performance.now();
    function frame(now) {
      const elapsed = Math.min(1, (now - start) / 400);
      previous.current = Math.round(from + (value - from) * (1 - (1 - elapsed) ** 3));
      setDisplay(previous.current);
      if (elapsed < 1) id = requestAnimationFrame(frame);
    }
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, [value]);
  return number(display);
}

export function Metrics({ usage, loading }) {
  return <div className="metrics">{cards.map(([id, label, Icon, color]) => <article className="metric panel" key={id}>
    <span className={`metric-icon ${color}`}><Icon size={18} strokeWidth={2} /></span>
    <span className="metric-name">{label}</span>
    {loading ? <span className="skeleton metric-skeleton" /> : <strong><AnimatedNumber value={usage?.[id] ?? 0} /></strong>}
  </article>)}</div>;
}

export function Chart({ days = [] }) {
  const [period, setPeriod] = useState(7);
  const [active, setActive] = useState(null);
  const data = days.slice(-period);
  const peak = Math.max(4, ...data.map(day => day.requests));
  const step = Math.ceil(peak / 4);
  const points = data.map((day, i) => [i * 600 / Math.max(data.length - 1, 1), 138 - day.requests * 138 / (step * 4)]);
  const line = points.map(point => point.join(',')).join(' ');
  const selected = active === null ? null : data[active];
  const dateLabel = day => new Date(`${day.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return <section className="panel chart-card">
    <PanelTitle title="API activity" description="Transformation requests over time">
      <Select aria-label="Chart date range" value={period} onChange={event => { setPeriod(Number(event.target.value)); setActive(null); }}>
        <option value="7">Last 7 days</option><option value="30">Last 30 days</option>
      </Select>
    </PanelTitle>
    <div className="chart">
      <div className="chart-y" aria-hidden>{[4, 3, 2, 1, 0].map(tick => <span key={tick}>{number(tick * step)}</span>)}</div>
      <div className="chart-body">
        <div className="plot" onMouseLeave={() => setActive(null)}>
          <svg viewBox="0 -4 600 147" preserveAspectRatio="none" aria-label="Daily transformation requests" role="img">
            <defs><linearGradient id="activity-fill" x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox"><stop stopColor="#8170f7" stopOpacity=".26" /><stop offset="1" stopColor="#8170f7" stopOpacity=".02" /></linearGradient></defs>
            {[0, 1, 2, 3, 4].map(i => <line key={i} x1="0" x2="600" y1={i * 34.5} y2={i * 34.5} stroke="#ebeaf3" vectorEffect="non-scaling-stroke" />)}
            {line && <><polygon points={`0,138 ${line} 600,138`} fill="url(#activity-fill)" />
              <polyline points={line} fill="none" stroke="#6a55ea" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              {period === 7 && points.map(([x, y], index) => <circle key={index} cx={x} cy={y} r="3.3" fill="#6a55ea" />)}</>}
            {selected && <line x1={points[active][0]} x2={points[active][0]} y1="0" y2="138" stroke="#9d8efa" strokeDasharray="4" />}
          </svg>
          <div className="chart-hit">{data.map((day, i) => <button key={day.date} type="button"
            onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)} onClick={() => setActive(i)}
            aria-label={`${dateLabel(day)}, ${number(day.requests)} requests`} />)}</div>
          {selected && <div role="status" className="chart-tooltip" style={{ left: `${Math.max(14, Math.min(86, active * 100 / (data.length - 1)))}%` }}>
            <strong>{number(selected.requests)} requests</strong><span>{dateLabel(selected)}</span>
          </div>}
        </div>
        <div className="chart-x" aria-hidden>{data.filter((_, i) => period === 7 || i % 7 === 0 || i === data.length - 1).map(day => <span key={day.date}>{dateLabel(day)}</span>)}</div>
      </div>
    </div>
  </section>;
}

export function Credits({ usage, onUsage }) {
  const available = usage?.available ?? 0;
  const total = (usage?.balance ?? 0) + (usage?.consumed ?? 0);
  const percent = total ? Math.round(available * 100 / total) : 0;
  return <section className="panel credit-card">
    <PanelTitle title="Credit balance" description="Your workspace allocation" />
    <div className="credit-body">
      <div className="credit-ring" style={{ '--percent': percent + '%' }}><div><strong>{number(available)}</strong><span>available</span></div></div>
      <div className="credit-legend"><div><i />Available <strong>{number(available)}</strong></div><div><i />Used <strong>{number(usage?.consumed)}</strong></div>
        {Boolean(usage?.reserved) && <div><i />Reserved <strong>{number(usage.reserved)}</strong></div>}</div>
    </div>
    {onUsage && <button className="button secondary credit-link" onClick={onUsage}>View usage</button>}
  </section>;
}

export function Modal({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="modal" ref={ref} onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === ref.current) onClose(); }}>
    <div className="modal-body"><div className="modal-head"><h2>{title}</h2><button aria-label="Close dialog" className="icon-button" onClick={onClose}><X size={19} /></button></div>
      {children}</div>
  </dialog>;
}

export function Toasts({ items, dismiss }) {
  return <div className="toasts" aria-live="polite">{items.map(item => <div key={item.id} className={`toast ${item.type}`}>
    {item.type === 'error' ? <TriangleAlert size={19} /> : item.type === 'info' ? <Clock3 size={19} /> : <Check size={19} />}
    <span>{item.message}</span><button className="icon-button" onClick={() => dismiss(item.id)} aria-label="Dismiss notification"><X size={16} /></button>
  </div>)}</div>;
}
