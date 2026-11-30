import React, { useEffect, useRef, useState } from 'react';
import { Crop, Download, Eye, Gauge, Image, KeyRound, Maximize, Repeat, SlidersHorizontal, Sparkles, UploadCloud, Wifi, X, Zap } from './icons.jsx';
import { request, uploadImage } from './client.js';
import { FileName, Modal, number, operations, PageTitle, PanelTitle, Select, Status, time } from './elements.jsx';

const icons = { resize: Maximize, compress: Gauge, convert: Repeat, crop: Crop, thumbnail: Image, quality: SlidersHorizontal };
const dimensions = ['resize', 'crop', 'thumbnail'];

export function Studio({ token, keys, jobs, online, costs, toast, requireAccess, acceptJob, refresh }) {
  const [file, setFile] = useState(null);
  const [original, setOriginal] = useState(null);
  const [drag, setDrag] = useState(false);
  const [form, setForm] = useState({ operation: 'resize', width: 800, height: 600, left: 0, top: 0, format: 'webp', quality: 75 });
  const [secret, setSecret] = useState('');
  const [playground, setPlayground] = useState(null);
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const uploaded = useRef(null);
  const retries = useRef(new Map());
  const input = useRef(null);
  const previewRequest = useRef(0);
  const submitting = useRef(false);
  const currentOperation = form.operation;

  useEffect(() => {
    if (!file) { setOriginal(null); return; }
    const url = URL.createObjectURL(file);
    setOriginal(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview]);
  useEffect(() => () => { previewRequest.current++; }, []);

  function choose(candidate) {
    if (!candidate || submitting.current) return;
    if (candidate.size > 10 * 1024 * 1024) { setError('Images must be 10 MB or smaller.'); return; }
    if (candidate.type && !['image/png', 'image/jpeg', 'image/webp'].includes(candidate.type)) {
      setError('Choose a PNG, JPEG, or WebP image.'); return;
    }
    setError(''); uploaded.current = null; retries.current.clear(); setProgress(null); setFile(candidate);
  }
  async function sample() {
    try {
      const response = await fetch('/sample.jpg');
      if (!response.ok) throw new Error('The sample image could not be loaded.');
      choose(new File([await response.blob()], 'alpine-lake.jpg', { type: 'image/jpeg' }));
    } catch (error) { setError(error.message); }
  }
  function setOption(name, value) { setForm(current => ({ ...current, [name]: value })); }

  async function keyForJob() {
    if (secret.trim()) return secret.trim();
    if (playground && !keys.some(key => key.id === playground.id && key.revokedAt)) return playground.token;
    const key = await request('/api/keys/generate', { token, method: 'POST', body: { label: 'Playground' } });
    setPlayground(key);
    return key.token;
  }

  async function submit(event, demoBatch = false) {
    event.preventDefault();
    if (submitting.current || !requireAccess()) return;
    if (!file) { setError('Choose an image or load the sample first.'); return; }
    submitting.current = true;
    setBusy(true); setBatch(demoBatch); setError('');
    try {
      if (!uploaded.current) {
        setProgress(0);
        uploaded.current = await uploadImage(file, token, setProgress);
        setProgress(100);
      }
      const key = await keyForJob();
      const preset = { operation: currentOperation };
      if (dimensions.includes(currentOperation)) Object.assign(preset, { width: Number(form.width), height: Number(form.height) });
      if (currentOperation === 'crop') Object.assign(preset, { left: Number(form.left), top: Number(form.top) });
      if (currentOperation === 'convert') preset.format = form.format;
      if (currentOperation === 'compress' || currentOperation === 'quality') preset.quality = Number(form.quality);
      const presets = demoBatch ? [{ operation: 'resize', width: 800, height: 500 }, { operation: 'thumbnail', width: 320, height: 220 }] : [preset];
      const results = await Promise.allSettled(presets.map(async options => {
        const body = { imageId: uploaded.current.id, ...options };
        const fingerprint = JSON.stringify(body);
        const idempotencyKey = retries.current.get(fingerprint) || crypto.randomUUID();
        retries.current.set(fingerprint, idempotencyKey);
        try {
          const { job, replayed } = await request('/api/transform', { method: 'POST', key, body, headers: { 'Idempotency-Key': idempotencyKey } });
          retries.current.delete(fingerprint);
          acceptJob(job);
          return replayed;
        } catch (error) {
          if (error.status && error.status < 500 && error.status !== 429) retries.current.delete(fingerprint);
          throw error;
        }
      }));
      const submitted = results.filter(result => result.status === 'fulfilled');
      const failures = results.filter(result => result.status === 'rejected');
      if (submitted.length) toast(submitted.length === 1 ? submitted[0].value ? 'Existing job recovered.' : 'Transformation queued.' : `${submitted.length} transformations queued.`);
      if (failures.length) setError(failures.map(result => result.reason.message).join(' '));
    } catch (error) { setError(error.message); }
    finally { submitting.current = false; setBusy(false); setBatch(false); refresh(); }
  }

  async function result(job, download) {
    const id = download ? null : ++previewRequest.current;
    if (!download) setPreview({ job });
    try {
      const image = await request(job.result.url + (download ? '?download=1' : ''), { token });
      if (!download && id !== previewRequest.current) return;
      const url = URL.createObjectURL(image);
      if (!download) { setPreview({ job, url }); return; }
      const link = document.createElement('a');
      link.href = url;
      link.download = `${job.name.replace(/\.[^.]+$/, '')}-${job.operation}.${job.format === 'jpeg' ? 'jpg' : job.format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    } catch (error) {
      if (!download && id === previewRequest.current) setPreview(null);
      toast(error.message, 'error');
    }
  }

  return <>
    <PageTitle title="Image processing" description="Upload an image, choose a transformation, and track the result.">
      {token && <span className={`connection ${online ? 'online' : ''}`}><Wifi size={16} />{online ? 'Live updates' : 'Reconnecting'}</span>}
    </PageTitle>
    <form className="studio-layout" onSubmit={submit}>
      <section className="panel studio-panel">
        <PanelTitle title="Source image" description="PNG, JPEG, or WebP · up to 10 MB" />
        <div className={`dropzone ${drag ? 'dragging' : ''} ${file ? 'has-file' : ''}`}
          onDragOver={event => { event.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={event => { event.preventDefault(); setDrag(false); choose(event.dataTransfer.files[0]); }}>
          <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={event => { choose(event.target.files[0]); event.target.value = ''; }} />
          {file ? <><img src={original || undefined} alt="Selected source" /><div className="source-caption"><FileName name={file.name} />
            <button type="button" className="icon-button" disabled={busy} aria-label="Remove source image" onClick={() => { setFile(null); setProgress(null); uploaded.current = null; retries.current.clear(); }}><X size={17} /></button></div></>
            : <><span className="drop-icon"><UploadCloud size={26} /></span><strong>Drag and drop an image</strong><span>or choose a file from your device</span>
              <button type="button" className="button secondary" onClick={() => input.current.click()}>Browse files</button></>}
        </div>
        {progress !== null && <div className="upload-progress"><div><span>{progress === 100 ? 'Image uploaded' : 'Uploading image'}</span><strong>{progress}%</strong></div>
          <progress aria-label="Image upload progress" max="100" value={progress} /></div>}
        <button type="button" className="button text-button" onClick={sample} disabled={busy}><Sparkles size={16} /> Use sample image</button>
      </section>
      <section className="panel studio-panel">
        <PanelTitle title="Transformation" description="Set the parameters for your output." />
        <div className="operation-grid" aria-label="Transformation operation">{Object.entries(operations).map(([id, label]) => {
          const Icon = icons[id];
          return <button key={id} type="button" className={id === currentOperation ? 'active' : ''} aria-pressed={id === currentOperation}
            disabled={busy} onClick={() => setOption('operation', id)}><Icon size={17} /> {label}</button>;
        })}</div>
        <div className="form studio-form">
          {dimensions.includes(currentOperation) && <div className="form-row">{['width', 'height'].map(name =>
            <label key={name}>{name === 'width' ? 'Width (px)' : 'Height (px)'}<input type="number" required min="1" max="4096" value={form[name]} onChange={event => setOption(name, event.target.value)} /></label>)}</div>}
          {currentOperation === 'crop' && <div className="form-row">{['left', 'top'].map(name =>
            <label key={name}>{name === 'left' ? 'Left offset (px)' : 'Top offset (px)'}<input type="number" required min="0" value={form[name]} onChange={event => setOption(name, event.target.value)} /></label>)}</div>}
          {currentOperation === 'convert' && <label>Output format<Select value={form.format} onChange={event => setOption('format', event.target.value)}>
            <option value="webp">WebP</option><option value="jpeg">JPEG</option><option value="png">PNG</option></Select></label>}
          {(currentOperation === 'quality' || currentOperation === 'compress') && <label>Quality · {form.quality}%<input type="range" min="1" max="100" value={form.quality} onChange={event => setOption('quality', event.target.value)} /></label>}
          <label>API key <span className="label-note"><KeyRound size={13} /> Optional in the playground</span>
            <input type="password" autoComplete="off" spellCheck="false" placeholder="Uses a workspace playground key if left blank" value={secret} onChange={event => setSecret(event.target.value)} /></label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="studio-submit"><span><Zap size={16} /> {costs[currentOperation]} {costs[currentOperation] === 1 ? 'credit' : 'credits'}</span>
            <button className="button primary" disabled={busy}>{busy && !batch ? 'Submitting…' : 'Queue transformation'}</button></div>
          <button type="button" className="button secondary full" onClick={event => submit(event, true)} disabled={busy}>
            {batch ? 'Submitting demo jobs…' : 'Queue two demo jobs · 3 credits'}</button>
        </div>
      </section>
    </form>
    <section className="panel jobs-panel">
      <PanelTitle title="Processing jobs" description="Track progress and get completed images." />
      {jobs.length ? <div className="job-list" aria-live="polite">{jobs.map(job => <article className="job" key={job.id}>
        <div className="job-ident"><FileName name={job.name} /><span>{operations[job.operation]} · {job.format.toUpperCase()} · {time(job.createdAt)}</span></div>
        <div className="job-state"><Status status={job.status} />
          {job.status === 'PROCESSING' && <div className="job-progress"><progress aria-label={`${job.name} processing progress`} max="100" value={job.progress} /><span>{job.progress}%</span></div>}
          {job.status === 'FAILED' && <span className="job-error">{job.error}</span>}</div>
        <div className="result-actions">{job.result && <><button className="button secondary compact" onClick={() => result(job, false)}><Eye size={15} /> Preview</button>
          <button className="button secondary compact" onClick={() => result(job, true)}><Download size={15} /> Download</button></>}</div>
      </article>)}</div> : <div className="jobs-empty"><Image size={27} /><strong>No jobs yet</strong><span>Queued and completed transformations will appear here.</span></div>}
    </section>
    {preview && <Modal title="Processed image" onClose={() => { previewRequest.current++; setPreview(null); }}>
      {preview.url ? <img className="result-preview" src={preview.url} alt={`Processed ${preview.job.name}`} /> : <div className="skeleton preview-skeleton" />}
      <div className="preview-caption">{preview.job.result.width} × {preview.job.result.height} px · {number(Math.ceil(preview.job.result.bytes / 1024))} KB
        <button className="button primary compact" onClick={() => result(preview.job, true)}><Download size={15} /> Download</button></div>
    </Modal>}
  </>;
}
