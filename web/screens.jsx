import React, { useEffect, useState } from 'react';
import { BookOpen, Copy, KeyRound, Plus, Trash, Zap } from './icons.jsx';
import { request } from './client.js';
import { Chart, Credits, DataTable, FileName, Metrics, Modal, number, operations, PageTitle, PanelTitle, Status, time } from './elements.jsx';

export function Overview({ usage, jobs, requests, loading, navigate, start, demo }) {
  const [activity, setActivity] = useState('jobs');
  return <>
    <PageTitle title="Overview" description="Monitor your image pipeline and API usage.">
      {demo && <span className="preview-label">Example data</span>}
      <button className="button primary" onClick={start}><Plus size={17} /> New transformation</button>
    </PageTitle>
    <section className="hero">
      <div className="hero-content"><div className="hero-label"><span /> IMAGE PROCESSING API</div>
        <h2>Transform images at scale.</h2>
        <p>Resize, compress, and convert images with one API.</p>
        <div className="hero-actions"><button className="button white" onClick={() => navigate('keys')}><KeyRound size={16} /> API keys</button>
          <button className="button translucent" onClick={() => navigate('docs')}><BookOpen size={16} /> Read the docs</button></div>
      </div>
      <div className="hero-art" aria-hidden="true">
        <div className="hero-photo rear" /><div className="hero-photo middle" />
        <div className="hero-photo front"><img src="/sample.jpg" alt="" /><div className="crop-frame"><i /><i /><i /><i /></div></div>
        <span className="format-label">WEBP</span><span className="art-spark one">✦</span><span className="art-spark two">✦</span>
      </div>
    </section>
    <Metrics usage={usage} loading={loading} />
    <div className="analytics"><Chart days={usage?.days} /><Credits usage={usage} onUsage={() => navigate('usage')} /></div>
    <section className="panel activity-panel">
      <PanelTitle title="Recent activity" description={demo ? 'Example transformations from the preview workspace' : 'Latest transformations in your workspace'}>
        <button className="button secondary compact" onClick={() => navigate('studio')}>View jobs</button>
      </PanelTitle>
      {!demo && <div className="tabs" aria-label="Recent activity view">
        <button className={activity === 'jobs' ? 'active' : ''} onClick={() => setActivity('jobs')}>Jobs</button>
        <button className={activity === 'requests' ? 'active' : ''} onClick={() => setActivity('requests')}>API requests</button>
      </div>}
      {activity === 'jobs' || demo ? <JobTable jobs={jobs.slice(0, 5)} /> : <RequestTable requests={requests.slice(0, 5)} />}
    </section>
  </>;
}

export function JobTable({ jobs, action }) {
  return <DataTable columns={['Image', 'Operation', 'Status', 'Credits', 'Submitted', ...(action ? ['Result'] : [])]}
    rows={jobs.map(job => [job.id, <FileName name={job.name} />, operations[job.operation], <Status status={job.status} />,
      job.status === 'FAILED' ? '0' : job.cost, time(job.createdAt), ...(action ? [action(job)] : [])])}
    empty="No transformations yet. Submit an image to get started." />;
}

function RequestTable({ requests }) {
  return <DataTable columns={['Endpoint', 'API key', 'Response', 'Job', 'Date']}
    rows={requests.map(row => [row.id, <code>POST /api/transform</code>, row.keyLabel, `${row.status} · ${row.code}`, row.jobId?.slice(0, 8) ?? '—', time(row.createdAt)])} />;
}

export function Keys({ token, keys, limit, refresh, toast, requireAccess }) {
  const [mode, setMode] = useState(null);
  const [label, setLabel] = useState('');
  const [revealed, setRevealed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function generate() {
    if (!requireAccess()) return;
    setRevealed(null); setLabel(''); setError(''); setMode('generate');
  }
  async function mutate(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      if (mode === 'generate') {
        const key = await request('/api/keys/generate', { token, method: 'POST', body: { label } });
        setRevealed(key); toast('API key generated.');
      } else {
        await request(`/api/keys/${mode.id}`, { token, method: 'DELETE' });
        setMode(null); toast('API key revoked.');
      }
      refresh();
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  const active = keys.filter(key => !key.revokedAt);
  return <>
    <PageTitle title="API keys" description="Manage the credentials used to authenticate your transformations.">
      <button className="button primary" onClick={generate}><Plus size={17} /> Generate key</button>
    </PageTitle>
    <div className="info-strip"><KeyRound size={20} /><div><strong>{active.length} active {active.length === 1 ? 'key' : 'keys'}</strong>
      <p>Each key can submit {limit} transformation requests per minute.</p></div></div>
    <section className="panel">
      <PanelTitle title="Workspace keys" description="Usage is measured per UTC minute." />
      <DataTable columns={['Name', 'API key', 'Status', 'This minute', 'Total requests', 'Last used', '']}
        rows={keys.map(key => [key.id, <strong>{key.label}</strong>, <code>{key.masked}</code>,
          <span className={`status ${key.revokedAt ? 'failed' : 'completed'}`}><i />{key.revokedAt ? 'Revoked' : 'Active'}</span>,
          <span>{key.used} used · {Math.max(0, limit - key.used)} left</span>, key.requests, time(key.lastUsedAt),
          !key.revokedAt && <button className="icon-button danger-text" aria-label={`Revoke ${key.label}`} onClick={() => { setError(''); setMode(key); }}><Trash size={17} /></button>])}
        empty="Generate an API key to start sending transformations." />
    </section>
    {mode && <Modal title={mode === 'generate' ? revealed ? 'Your new API key' : 'Generate API key' : 'Revoke API key'} onClose={() => { if (!busy) { setMode(null); setRevealed(null); } }}>
      {revealed ? <>
        <p>Copy this key now. The workspace only displays a masked version after you close this window.</p>
        <div className="secret"><code>{revealed.token}</code><button className="icon-button" aria-label="Copy API key" onClick={async () => {
          try { await navigator.clipboard.writeText(revealed.token); toast('API key copied.'); }
          catch { toast('Select the key text to copy it.', 'info'); }
        }}><Copy size={17} /></button></div>
        <button className="button primary full" onClick={() => { setMode(null); setRevealed(null); }}>Done</button>
      </> : <form className="form" onSubmit={mutate}>
        {mode === 'generate' ? <label>Key name<input autoFocus required maxLength={64} placeholder="e.g. Website pipeline" value={label} onChange={event => setLabel(event.target.value)} /></label>
          : <p>Revoke <strong>{mode.label}</strong>? Requests using this key will be rejected immediately.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className={`button full ${mode === 'generate' ? 'primary' : 'danger'}`} disabled={busy}>{busy ? 'Saving…' : mode === 'generate' ? 'Generate key' : 'Revoke key'}</button>
      </form>}
    </Modal>}
  </>;
}

export function Usage({ usage, history }) {
  const [tab, setTab] = useState('requests');
  const kinds = { GRANT: 'Starting credits', HOLD: 'Reservation', CHARGE: 'Job charge', RELEASE: 'Reservation released' };
  return <>
    <PageTitle title="Usage & billing" description="Review request volume, credit usage, and transaction history." />
    <div className="analytics"><Chart days={usage?.days} /><Credits usage={usage} /></div>
    <section className="panel">
      <PanelTitle title="Usage history" description="Your latest 100 entries per view." />
      <div className="tabs" aria-label="Usage history view">
        <button className={tab === 'requests' ? 'active' : ''} onClick={() => setTab('requests')}>API requests</button>
        <button className={tab === 'transactions' ? 'active' : ''} onClick={() => setTab('transactions')}>Transactions</button>
      </div>
      {tab === 'requests' ? <RequestTable requests={history?.requests ?? []} />
        : <DataTable columns={['Transaction', 'Credits', 'Available after', 'Job', 'Date']}
          rows={(history?.transactions ?? []).map(row => [row.id, kinds[row.kind], number(row.amount), number(row.balanceAfter), row.jobId?.slice(0, 8) ?? '—', time(row.createdAt)])} />}
    </section>
  </>;
}

export function Docs({ navigate, costMap }) {
  const code = [
    `curl -X POST '${location.origin}/api/images/upload' \\`,
    `  -H "X-API-Key: $PIXELPIPE_KEY" -F 'image=@public/sample.jpg'`,
    '',
    `curl -X POST '${location.origin}/api/transform' \\`,
    `  -H "X-API-Key: $PIXELPIPE_KEY" \\`,
    `  -H 'Content-Type: application/json' -H 'Idempotency-Key: sample-resize' \\`,
    `  -d '{"imageId":"<image-id>","operation":"resize","width":800,"height":500}'`,
  ].join('\n');
  return <>
    <PageTitle title="API documentation" description="Use Pixelpipe from your application or command line.">
      <button className="button primary" onClick={() => navigate('keys')}><KeyRound size={17} /> Manage API keys</button>
    </PageTitle>
    <section className="panel docs-panel"><PanelTitle title="Quick start" description="Set PIXELPIPE_KEY to an active key, then upload and transform an image." />
      <pre>{code}</pre><p>Read the job with <code>GET /api/jobs/:jobId</code>. After it completes, download its image with <code>GET /api/jobs/:jobId/result?download=1</code>. Send the same API key header for both calls.</p>
    </section>
    <section className="panel"><PanelTitle title="OpenAPI reference" description="View request and response schemas or send test requests from Swagger UI.">
      <a className="button secondary" href="/api/docs">Open Swagger UI</a>
    </PanelTitle></section>
    <section className="panel"><PanelTitle title="Operations and credits" description="The API reserves credits when you queue a job and charges them when the job completes." />
      <DataTable columns={['Operation', 'Value', 'Parameters', 'Credits']} rows={Object.entries(operations).map(([id, label]) =>
        [id, label, <code>{id}</code>, { resize: 'width, height', crop: 'left, top, width, height', thumbnail: 'width, height',
          convert: 'format (png, jpeg, webp)', compress: 'quality (1–100)', quality: 'quality (1–100)' }[id], costMap[id]])} />
    </section>
  </>;
}

export function Admin({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        setData(await request('/api/admin', { token, signal: controller.signal }));
        setError('');
      } catch (error) { if (error.name !== 'AbortError') setError(error.message); }
    }
    load();
    const timer = setInterval(load, 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [token]);
  const labels = { users: 'Registered users', requests: 'API requests', completed: 'Images processed', consumed: 'Credits consumed', activeKeys: 'Active keys', failed: 'Failed jobs' };
  return <>
    <PageTitle title="Administration" description="Monitor users and processing activity across Pixelpipe." />
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="metrics admin-metrics">{Object.entries(labels).map(([id, label]) => <article className="panel metric" key={id}>
      <span className="metric-icon indigo"><Zap size={18} /></span><span className="metric-name">{label}</span>
      {data ? <strong>{number(data.totals[id])}</strong> : <span className="skeleton metric-skeleton" />}
    </article>)}</div>
    <section className="panel"><PanelTitle title="Recent jobs" /><DataTable columns={['Image', 'User', 'Status', 'Progress', 'Submitted']}
      rows={(data?.jobs ?? []).map(job => [job.id, <FileName name={job.name} />, job.email, <Status status={job.status} />, `${job.progress}%`, time(job.createdAt)])} /></section>
    <section className="panel"><PanelTitle title="Recent API requests" /><DataTable columns={['User', 'Key', 'Response', 'Date']}
      rows={(data?.requests ?? []).map(item => [item.id, item.email, item.label, `${item.status} · ${item.code}`, time(item.createdAt)])} /></section>
    <section className="panel"><PanelTitle title="Users" /><DataTable columns={['Name', 'Email', 'Role', 'Credits', 'Joined']}
      rows={(data?.users ?? []).map(user => [user.id, user.name, user.email, user.demo ? 'Demo' : user.role, user.available, time(user.createdAt)])} /></section>
  </>;
}
