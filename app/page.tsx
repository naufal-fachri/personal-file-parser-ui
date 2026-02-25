"use client";

import { useState, useRef, useCallback, useEffect } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8002";
const MAX_FILES = 5;

type Stage = "idle" | "reading" | "extraction" | "chunking" | "upserting" | "uploading" | "completed" | "failed";

interface ProgressEvent {
  stage: Stage; status: string; message: string;
  percent?: number; completed_pages?: number; total_pages?: number;
  file_metadata?: { file_name: string; file_id: string; file_url?: string; file_type?: string; };
  success?: boolean; error?: string | null;
}
interface OcrPage { page_index: number; text: string; }
interface OcrResult { status: boolean; file_id: string; total_pages: number; pages: OcrPage[]; }

interface FileJob {
  id: string;
  file: File;
  stage: Stage;
  progress: ProgressEvent | null;
  logs: ProgressEvent[];
  ocrResult: OcrResult | null;
  pdfUrl: string | null;
}

const STAGE_CFG: Record<string, { label: string; icon: string; order: number }> = {
  reading:    { label: "Reading file",       icon: "📖", order: 1 },
  extraction: { label: "OCR Extraction",     icon: "🔍", order: 2 },
  chunking:   { label: "Chunking",           icon: "✂️",  order: 3 },
  upserting:  { label: "Indexing vectors",   icon: "🧠", order: 4 },
  uploading:  { label: "Uploading to MinIO", icon: "☁️",  order: 5 },
  completed:  { label: "Done",               icon: "✅", order: 6 },
  failed:     { label: "Failed",             icon: "❌", order: 6 },
};
const STAGES = ["reading","extraction","chunking","upserting","uploading","completed"];

let _jobCounter = 0;
function makeId() { return `job-${++_jobCounter}-${Date.now()}`; }

export default function Home() {
  const [jobs, setJobs] = useState<FileJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [userId, setUserId] = useState("user_001");
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeTab, setActiveTab] = useState<"text"|"pdf"|null>("text");
  const [selectedPage, setSelectedPage] = useState(0);
  const [collapseUpload, setCollapseUpload] = useState(false);
  const [collapseProgress, setCollapseProgress] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Track abort for current processing
  const abortRef = useRef<boolean>(false);

  const selectedJob = jobs.find(j => j.id === selectedJobId) ?? jobs[0] ?? null;

  const updateJob = useCallback((id: string, updater: (j: FileJob) => FileJob) => {
    setJobs(prev => prev.map(j => j.id === id ? updater(j) : j));
  }, []);

  const addFiles = useCallback((newFiles: File[]) => {
    setJobs(prev => {
      const slots = MAX_FILES - prev.length;
      if (slots <= 0) return prev;
      const toAdd = newFiles.slice(0, slots).map(file => ({
        id: makeId(),
        file,
        stage: "idle" as Stage,
        progress: null,
        logs: [],
        ocrResult: null,
        pdfUrl: file.type === "application/pdf" ? URL.createObjectURL(file) : null,
      }));
      return [...prev, ...toAdd];
    });
  }, []);

  const removeJob = useCallback((id: string) => {
    setJobs(prev => {
      const job = prev.find(j => j.id === id);
      if (job?.pdfUrl) URL.revokeObjectURL(job.pdfUrl);
      return prev.filter(j => j.id !== id);
    });
    setSelectedJobId(prev => prev === id ? null : prev);
  }, []);

  const resetAll = useCallback(() => {
    abortRef.current = true; // signal any in-progress fetch to stop
    setJobs(prev => {
      prev.forEach(j => { if (j.pdfUrl) URL.revokeObjectURL(j.pdfUrl); });
      return [];
    });
    setSelectedJobId(null);
    setIsProcessing(false);
    setActiveTab("text");
    setSelectedPage(0);
    setCollapseUpload(false);
    setCollapseProgress(false);
    // Reset abort after a tick so new uploads can start
    setTimeout(() => { abortRef.current = false; }, 100);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setIsDragging(false);
    addFiles(Array.from(e.dataTransfer.files));
  }, [addFiles]);

  const fetchOcr = async (fid: string, jobId: string, retries = 8, delayMs = 1500) => {
    for (let i = 0; i < retries; i++) {
      if (abortRef.current) return;
      try {
        const res = await fetch(`${API_URL}/doc/ocr_result/${fid}`);
        if (res.status === 200) {
          const data = await res.json();
          if (data && !Array.isArray(data.pages)) data.pages = [];
          if (!abortRef.current) {
            updateJob(jobId, j => ({ ...j, ocrResult: data }));
          }
          return;
        } else if (res.status === 202) {
          await new Promise(r => setTimeout(r, delayMs));
        } else { return; }
      } catch { return; }
    }
  };

  const processJob = async (job: FileJob) => {
    if (abortRef.current) return;

    // Reset this job state freshly before processing
    updateJob(job.id, j => ({ ...j, stage: "reading", logs: [], progress: null, ocrResult: null }));

    const fd = new FormData();
    fd.append("file", job.file);
    fd.append("user_id", userId);

    try {
      const res = await fetch(`${API_URL}/doc/extract`, { method: "POST", body: fd });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder(); let buf = "";

      while (true) {
        if (abortRef.current) { reader.cancel(); return; }
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n"); buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.trim();
          if (!line.startsWith("data:")) continue;
          try {
            const evt: ProgressEvent = JSON.parse(line.slice(5).trim());
            if (abortRef.current) return;
            updateJob(job.id, j => ({
              ...j,
              stage: evt.stage,
              progress: evt,
              logs: [...j.logs, evt],
            }));
            if (evt.stage === "completed" && evt.file_metadata?.file_id) {
              await fetchOcr(evt.file_metadata.file_id, job.id);
            }
          } catch { /* */ }
        }
      }
    } catch {
      if (!abortRef.current) {
        updateJob(job.id, j => ({ ...j, stage: "failed" }));
      }
    }
  };

  const handleUploadAll = async () => {
    const pending = jobs.filter(j => j.stage === "idle");
    if (!pending.length || isProcessing) return;
    abortRef.current = false;
    setIsProcessing(true);
    setSelectedJobId(pending[0].id);
    // Auto collapse upload panel when processing starts
    setCollapseUpload(true);
    setCollapseProgress(false);
    for (const job of pending) {
      if (abortRef.current) break;
      setSelectedJobId(job.id);
      await processJob(job);
    }
    setIsProcessing(false);
  };

  const fmtSize = (b: number) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b/1024).toFixed(1)} KB` : `${(b/1048576).toFixed(1)} MB`;

  const getStatus = (stage: string, job: FileJob): "done"|"active"|"pending"|"failed" => {
    if (job.stage === "idle") return "pending";
    if (job.stage === "failed") {
      const last = job.logs.findLast(l => l.stage !== "failed")?.stage ?? "reading";
      const a = STAGE_CFG[stage]?.order ?? 0, c = STAGE_CFG[last]?.order ?? 0;
      return a < c ? "done" : a === c ? "failed" : "pending";
    }
    const a = STAGE_CFG[stage]?.order ?? 0, c = STAGE_CFG[job.stage]?.order ?? 0;
    if (job.stage === "completed") return "done";
    return a < c ? "done" : a === c ? "active" : "pending";
  };

  const isPdf = (job: FileJob) => job.file.name.toLowerCase().endsWith(".pdf");
  const isActive = (job: FileJob) => !["idle","completed","failed"].includes(job.stage);
  const pendingCount = jobs.filter(j => j.stage === "idle").length;
  const doneCount = jobs.filter(j => j.stage === "completed").length;

  useEffect(() => { setSelectedPage(0); setActiveTab("text"); }, [selectedJobId]);

  return (
    <div className="shell">
      {/* ── Sidebar ── */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo">FP</div>
          <div>
            <div className="brand-name">FileParser</div>
            <div className="brand-sub">Document Intelligence</div>
          </div>
        </div>
        <nav className="snav">
          <a href="#" className="sni active"><span>↑</span> Upload</a>
          <a href="/docs" className="sni" target="_blank"><span>≡</span> API Docs</a>
          <a href="/health" className="sni" target="_blank"><span>◉</span> Health</a>
        </nav>

        {selectedJob && (
          <>
            <div className="sec-title">PIPELINE</div>
            <div className="pipeline">
              {STAGES.map(stage => {
                const st = getStatus(stage, selectedJob);
                const cfg = STAGE_CFG[stage];
                return (
                  <div key={stage} className={`ps ps-${st}`}>
                    <div className={`pi ${st==="active"?"pi-pulse":""}`}>
                      {st==="done"    && <span className="pi-ok">✓</span>}
                      {st==="active"  && <span className="pi-dot pi-active" />}
                      {st==="failed"  && <span className="pi-fail">✕</span>}
                      {st==="pending" && <span className="pi-dot" />}
                    </div>
                    <span className="ps-label">{cfg.label}</span>
                    {st==="active" && <span className="ps-spin" />}
                  </div>
                );
              })}
            </div>
            {selectedJob.logs.length > 0 && (
              <div className="logp">
                <div className="sec-title">STREAM LOG</div>
                <div className="log-list">
                  {selectedJob.logs.map((l, i) => (
                    <div key={i} className={`le ${l.stage==="failed"||l.status==="error"?"le-err":l.stage==="completed"?"le-ok":""}`}>
                      <span className="le-tag">{l.stage}</span>
                      <span className="le-msg">{l.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        <div className="sfooter">
          <div className="uchip"><div className="uav">N</div><span>{userId}</span></div>
        </div>
      </aside>

      {/* ── Main ── */}
      <main className="main">
        <header className="mhdr">
          <div>
            <h1 className="mtitle">Document Extraction</h1>
            <p className="msub">Upload up to {MAX_FILES} files — extract, chunk &amp; index to Qdrant</p>
          </div>
          {jobs.length > 0 && (
            <button className="bghost" onClick={resetAll}>↺ Clear All</button>
          )}
        </header>

        {/* Top grid */}
        <div className="tgrid">

          {/* ── 01 Upload card ── */}
          <div className="card">
            <div className="chdr chdr-click" onClick={() => setCollapseUpload(v => !v)}>
              <span className="cnum">01</span>
              <span className="ctitle">Select Files</span>
              <span className="pill pill-b">{jobs.length} / {MAX_FILES}</span>
              <span className="collapse-arrow">{collapseUpload ? "▶" : "▼"}</span>
            </div>
            {!collapseUpload && (
              <div className="cbody">
                {jobs.length < MAX_FILES && (
                  <div
                    className={`dz ${isDragging?"dz-over":""}`}
                    onDragOver={e=>{e.preventDefault();setIsDragging(true);}}
                    onDragLeave={()=>setIsDragging(false)}
                    onDrop={handleDrop}
                    onClick={()=>fileInputRef.current?.click()}
                  >
                    <input ref={fileInputRef} type="file" accept=".pdf,.docx,.doc"
                      className="sr-only" multiple
                      onChange={e=>e.target.files&&addFiles(Array.from(e.target.files))} />
                    <div className="dzph">
                      <div className="dz-arrow">↑</div>
                      <div className="dz-txt">Drop files here or <span className="dz-link">click to browse</span></div>
                      <div className="dz-hint">PDF, DOCX, DOC · max {MAX_FILES} files</div>
                    </div>
                  </div>
                )}

                {jobs.length > 0 && (
                  <div className="flist">
                    {jobs.map((job) => (
                      <div
                        key={job.id}
                        className={`fitem ${selectedJob?.id===job.id?"fitem-sel":""} fitem-${job.stage}`}
                        onClick={() => setSelectedJobId(job.id)}
                      >
                        <span className="ftype-icon">{isPdf(job)?"📕":"📘"}</span>
                        <div className="finfo">
                          <div className="fname">{job.file.name}</div>
                          <div className="fmeta">
                            <span className="fsize">{fmtSize(job.file.size)}</span>
                            {job.stage !== "idle" && (
                              <span className={`fstage-tag fstage-${job.stage}`}>
                                {STAGE_CFG[job.stage]?.icon} {job.stage}
                              </span>
                            )}
                          </div>
                        </div>
                        {isActive(job)        && <span className="f-spinner" />}
                        {job.stage==="completed" && <span className="f-done">✓</span>}
                        {job.stage==="failed"    && <span className="f-fail">✕</span>}
                        {job.stage==="idle" && !isProcessing && (
                          <button className="frmv" onClick={e=>{e.stopPropagation();removeJob(job.id);}}>✕</button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="field">
                  <label className="flabel">User ID</label>
                  <input className="finput" value={userId} onChange={e=>setUserId(e.target.value)} placeholder="user_001"/>
                </div>

                <button
                  className={`bprimary ${isProcessing?"bload":""}`}
                  disabled={pendingCount===0||isProcessing}
                  onClick={handleUploadAll}
                >
                  {isProcessing
                    ? <><span className="spin-sm"/>Processing {doneCount+1} / {jobs.length}...</>
                    : <><span>↑</span>Extract {pendingCount} File{pendingCount!==1?"s":""}</>}
                </button>
              </div>
            )}
          </div>

          {/* ── 02 Progress card ── */}
          <div className="card">
            <div className="chdr chdr-click" onClick={() => setCollapseProgress(v => !v)}>
              <span className="cnum">02</span>
              <span className="ctitle">Progress</span>
              {selectedJob?.stage==="completed" && <span className="pill pill-g">Complete</span>}
              {selectedJob?.stage==="failed"    && <span className="pill pill-r">Failed</span>}
              {selectedJob && isActive(selectedJob) && <span className="pill pill-b">Running</span>}
              {jobs.length > 1 && (
                <div className="job-tabs" onClick={e=>e.stopPropagation()}>
                  {jobs.map((job, i) => (
                    <button
                      key={job.id}
                      className={`job-tab ${selectedJob?.id===job.id?"job-tab-on":""} job-tab-${job.stage}`}
                      onClick={() => setSelectedJobId(job.id)}
                      title={job.file.name}
                    >{i+1}</button>
                  ))}
                </div>
              )}
              <span className="collapse-arrow">{collapseProgress ? "▶" : "▼"}</span>
            </div>
            {!collapseProgress && (
              <div className="cbody">
                {!selectedJob || selectedJob.stage==="idle" ? (
                  <div className="empty"><div className="empty-ic">○</div><p className="empty-tx">Waiting for upload</p></div>
                ) : (
                  <div className="prog-inner">
                    <div className="prog-file-name">{selectedJob.file.name}</div>
                    <div className={`stage-p stage-${selectedJob.stage}`}>
                      <span className="s-emoji">{STAGE_CFG[selectedJob.stage]?.icon}</span>
                      <div className="s-text">
                        <div className="s-name">{STAGE_CFG[selectedJob.stage]?.label}</div>
                        <div className="s-msg">{selectedJob.progress?.message}</div>
                      </div>
                      {isActive(selectedJob) && <span className="spin-sm ml-auto"/>}
                    </div>

                    {isPdf(selectedJob) && selectedJob.stage==="extraction" && (selectedJob.progress?.percent ?? -1) >= 0 && (
                      <div className="ocrb">
                        <div className="ocr-row"><span>OCR Progress</span><span className="ocr-pct">{Math.round(selectedJob.progress?.percent??0)}%</span></div>
                        <div className="ptrack"><div className="pfill" style={{width:`${selectedJob.progress?.percent??0}%`}}/></div>
                        <div className="ocr-pg">Page {selectedJob.progress?.completed_pages} / {selectedJob.progress?.total_pages}</div>
                      </div>
                    )}

                    {selectedJob.progress?.file_metadata && (selectedJob.stage==="completed"||selectedJob.stage==="failed") && (
                      <div className="mlist">
                        <div className="mrow"><span className="mk">File</span><span className="mv">{selectedJob.progress.file_metadata.file_name}</span></div>
                        <div className="mrow"><span className="mk">ID</span><span className="mv mono">{selectedJob.progress.file_metadata.file_id?.slice(0,20)}…</span></div>
                        {selectedJob.progress.file_metadata.file_url && (
                          <div className="mrow"><span className="mk">URL</span><span className="mv mono truncate">{selectedJob.progress.file_metadata.file_url}</span></div>
                        )}
                        {selectedJob.progress.error && (
                          <div className="mrow mrow-err"><span className="mk">Error</span><span className="mv">{selectedJob.progress.error}</span></div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* ── 03 Document viewer ── */}
        {selectedJob && (selectedJob.pdfUrl || selectedJob.ocrResult) && (
          <div className="card rcard">
            <div className="chdr">
              <span className="cnum">03</span>
              <span className="ctitle">Document Viewer</span>
              <span className="ctitle-sub">{selectedJob.file.name}</span>
              {selectedJob.ocrResult && <span className="pill pill-b">{selectedJob.ocrResult.total_pages} pages</span>}
              <div className="tabs">
                {selectedJob.ocrResult && <button className={`tab ${activeTab==="text"?"tab-on":""}`} onClick={()=>setActiveTab(activeTab==="text"?null:"text")}>Extracted Text</button>}
                {selectedJob.pdfUrl    && <button className={`tab ${activeTab==="pdf"?"tab-on":""}`}  onClick={()=>setActiveTab(activeTab==="pdf"?null:"pdf")}>PDF Preview</button>}
              </div>
            </div>

            {activeTab==="pdf" && selectedJob.pdfUrl && (
              <div className="pdf-wrap"><iframe src={selectedJob.pdfUrl} title="PDF" className="pdf-frame"/></div>
            )}

            {activeTab==="text" && selectedJob.ocrResult && (
              <div className="rlayout">
                <div className="psidebar">
                  <div className="sec-title" style={{padding:"10px 8px 6px"}}>PAGES</div>
                  <div className="plist">
                    {(selectedJob.ocrResult.pages??[]).map(page => (
                      <button key={page.page_index} className={`pbtn ${selectedPage===page.page_index?"pbtn-on":""}`} onClick={()=>setSelectedPage(page.page_index)}>
                        <span className="pnum">pg {page.page_index+1}</span>
                        <span className="psnip">{page.text.slice(0,50).trim()}…</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="pviewer">
                  <div className="pvtop">
                    <span className="pvlabel">Page {selectedPage+1} / {selectedJob.ocrResult.total_pages}</span>
                    <button className="bcopy" onClick={()=>navigator.clipboard.writeText((selectedJob.ocrResult!.pages??[])[selectedPage]?.text??"")}>Copy text</button>
                  </div>
                  <div className="ptext">{(selectedJob.ocrResult.pages??[])[selectedPage]?.text??""}</div>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      <style jsx global>{`
        @import url('https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,300;14..32,400;14..32,500;14..32,600;14..32,700&display=swap');
        *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
        :root{
          --bg:#0d0d0d;--s1:#141414;--s2:#1a1a1a;--s3:#212121;
          --bd:#2a2a2a;--bd2:#333;--ac:#10a37f;--ac2:#1cc29f;
          --blue:#3b82f6;--red:#ef4444;--green:#22c55e;
          --tx:#ececec;--tx2:#888;--tx3:#555;
          --f:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
          --m:'SF Mono','Fira Code','Cascadia Code',monospace;
          --r:10px;--r2:12px;
        }
        html,body{height:100%;background:var(--bg);color:var(--tx);font-family:var(--f);font-size:13.5px;line-height:1.55;-webkit-font-smoothing:antialiased}
        .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
        .mono{font-family:var(--m)!important;font-size:11.5px!important}
        .truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .ml-auto{margin-left:auto}

        .shell{display:flex;height:100vh;overflow:hidden}

        /* sidebar */
        .sidebar{width:228px;min-width:228px;background:var(--s1);border-right:1px solid var(--bd);display:flex;flex-direction:column;overflow-y:auto}
        .brand{display:flex;align-items:center;gap:10px;padding:18px 16px 16px;border-bottom:1px solid var(--bd)}
        .brand-logo{width:30px;height:30px;border-radius:7px;background:var(--ac);color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;letter-spacing:-.3px}
        .brand-name{font-size:13.5px;font-weight:600;letter-spacing:-.3px}
        .brand-sub{font-size:10px;color:var(--tx3);text-transform:uppercase;letter-spacing:.7px;margin-top:1px}
        .snav{padding:10px 8px 2px}
        .sni{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:7px;color:var(--tx2);text-decoration:none;font-size:13px;font-weight:500;transition:all .1s;margin-bottom:1px}
        .sni:hover,.sni.active{background:var(--s3);color:var(--tx)}
        .sec-title{font-size:10px;font-weight:600;color:var(--tx3);letter-spacing:.8px;padding:14px 16px 6px;text-transform:uppercase}
        .pipeline{padding:0 8px 4px}
        .ps{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;font-size:12.5px;color:var(--tx3);transition:all .12s;margin-bottom:1px}
        .ps-active{background:rgba(16,163,127,.08);color:var(--tx)}
        .ps-done{color:var(--tx2)}.ps-failed{color:var(--red)}
        .pi{width:16px;height:16px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0}
        .pi-dot{width:6px;height:6px;border-radius:50%;background:var(--bd2)}
        .pi-active{background:var(--ac)}
        .pi-ok{font-size:10px;color:var(--green);line-height:1}
        .pi-fail{font-size:10px;color:var(--red);line-height:1}
        .pi-pulse .pi-dot{animation:pulse 1.2s ease-in-out infinite}
        @keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.3;transform:scale(.5)}}
        .ps-label{flex:1;line-height:1.4}
        .ps-spin{width:11px;height:11px;border:1.5px solid var(--bd);border-top-color:var(--ac);border-radius:50%;animation:spin .6s linear infinite;margin-left:auto;flex-shrink:0}
        @keyframes spin{to{transform:rotate(360deg)}}
        .logp{padding:0 8px;flex:1;min-height:0;display:flex;flex-direction:column}
        .log-list{overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:1px;max-height:160px}
        .le{padding:4px 8px;border-radius:5px;display:flex;flex-direction:column;gap:1px}
        .le-ok{color:var(--green)}.le-err{color:var(--red)}
        .le-tag{font-family:var(--m);font-size:9px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--tx3)}
        .le-ok .le-tag{color:var(--green);opacity:.7}.le-err .le-tag{color:var(--red);opacity:.7}
        .le-msg{font-family:var(--m);font-size:10px;color:var(--tx3)}
        .le-ok .le-msg{color:var(--green);opacity:.7}.le-err .le-msg{color:var(--red);opacity:.7}
        .sfooter{padding:12px;border-top:1px solid var(--bd);margin-top:auto}
        .uchip{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--tx2)}
        .uav{width:24px;height:24px;border-radius:50%;background:var(--s3);border:1px solid var(--bd2);display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;color:var(--tx);flex-shrink:0}

        /* main */
        .main{flex:1;overflow-y:auto;padding:28px;display:flex;flex-direction:column;gap:14px;background:var(--bg)}
        .mhdr{display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:2px}
        .mtitle{font-size:21px;font-weight:700;letter-spacing:-.5px;line-height:1.2}
        .msub{font-size:13px;color:var(--tx2);margin-top:4px;font-weight:400}
        .bghost{padding:7px 13px;border-radius:var(--r);background:transparent;border:1px solid var(--bd2);color:var(--tx2);cursor:pointer;font-family:var(--f);font-size:12.5px;font-weight:500;transition:all .1s}
        .bghost:hover{border-color:var(--tx2);color:var(--tx)}
        .tgrid{display:grid;grid-template-columns:1fr 1fr;gap:14px}
        @media(max-width:860px){.tgrid{grid-template-columns:1fr}}

        /* card */
        .card{background:var(--s1);border:1px solid var(--bd);border-radius:var(--r2);overflow:hidden}
        .chdr{display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--bd);background:var(--s2)}
        .chdr-click{cursor:pointer;user-select:none;transition:background .12s}
        .chdr-click:hover{background:var(--s3)}
        .cnum{font-family:var(--m);font-size:10px;color:var(--ac);background:rgba(16,163,127,.1);padding:2px 7px;border-radius:5px;flex-shrink:0}
        .ctitle{font-size:13.5px;font-weight:600;letter-spacing:-.2px}
        .ctitle-sub{font-size:11px;color:var(--tx3);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:200px}
        .collapse-arrow{margin-left:auto;font-size:10px;color:var(--tx3);transition:transform .15s}
        .cbody{padding:16px;display:flex;flex-direction:column;gap:12px}
        .pill{font-size:11px;font-weight:500;padding:2px 9px;border-radius:99px;flex-shrink:0}
        .pill-g{background:rgba(34,197,94,.1);color:var(--green)}
        .pill-r{background:rgba(239,68,68,.1);color:var(--red)}
        .pill-b{background:rgba(59,130,246,.1);color:var(--blue)}

        /* dropzone */
        .dz{border:1.5px dashed var(--bd2);border-radius:var(--r);padding:20px 16px;cursor:pointer;transition:all .15s;text-align:center}
        .dz:hover,.dz-over{border-color:var(--ac);background:rgba(16,163,127,.04)}
        .dzph{display:flex;flex-direction:column;align-items:center;gap:6px}
        .dz-arrow{font-size:22px;color:var(--tx3)}
        .dz-txt{font-size:13px;color:var(--tx2)}
        .dz-link{color:var(--ac)}
        .dz-hint{font-size:11px;color:var(--tx3)}

        /* file list */
        .flist{display:flex;flex-direction:column;gap:3px}
        .fitem{display:flex;align-items:center;gap:10px;padding:9px 11px;border-radius:var(--r);border:1px solid var(--bd);background:var(--s2);cursor:pointer;transition:all .12s}
        .fitem:hover{border-color:var(--bd2)}
        .fitem-sel{border-color:var(--ac)!important;background:rgba(16,163,127,.06)!important}
        .fitem-completed{border-color:rgba(34,197,94,.2)}
        .fitem-failed{border-color:rgba(239,68,68,.2)}
        .ftype-icon{font-size:20px;flex-shrink:0}
        .finfo{flex:1;min-width:0}
        .fname{font-size:12.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .fmeta{display:flex;align-items:center;gap:8px;margin-top:2px}
        .fsize{font-size:11px;color:var(--tx3)}
        .fstage-tag{font-size:10px;color:var(--tx3);background:var(--s3);padding:1px 6px;border-radius:4px}
        .fstage-tag.fstage-completed{color:var(--green);background:rgba(34,197,94,.1)}
        .fstage-tag.fstage-failed{color:var(--red);background:rgba(239,68,68,.1)}
        .fstage-tag.fstage-extraction,.fstage-tag.fstage-reading,.fstage-tag.fstage-chunking,.fstage-tag.fstage-upserting,.fstage-tag.fstage-uploading{color:var(--blue);background:rgba(59,130,246,.1)}
        .f-spinner{width:14px;height:14px;border:2px solid var(--bd2);border-top-color:var(--ac);border-radius:50%;animation:spin .6s linear infinite;flex-shrink:0}
        .f-done{color:var(--green);font-size:14px;font-weight:600;flex-shrink:0}
        .f-fail{color:var(--red);font-size:14px;flex-shrink:0}
        .frmv{background:none;border:none;color:var(--tx3);cursor:pointer;font-size:13px;padding:3px 5px;border-radius:5px;transition:all .1s;flex-shrink:0}
        .frmv:hover{background:rgba(239,68,68,.1);color:var(--red)}

        /* job tabs */
        .job-tabs{display:flex;gap:2px}
        .job-tab{width:22px;height:22px;border-radius:5px;border:1px solid var(--bd2);background:var(--s3);color:var(--tx2);font-size:11px;font-weight:600;cursor:pointer;transition:all .1s;display:flex;align-items:center;justify-content:center}
        .job-tab:hover{border-color:var(--tx2);color:var(--tx)}
        .job-tab-on{border-color:var(--ac)!important;background:rgba(16,163,127,.1)!important;color:var(--ac)!important}
        .job-tab-completed{border-color:rgba(34,197,94,.3)!important}
        .job-tab-failed{border-color:rgba(239,68,68,.3)!important}

        /* field */
        .field{display:flex;flex-direction:column;gap:5px}
        .flabel{font-size:10.5px;font-weight:600;color:var(--tx3);text-transform:uppercase;letter-spacing:.6px}
        .finput{padding:8px 11px;border-radius:var(--r);background:var(--s2);border:1px solid var(--bd2);color:var(--tx);font-family:var(--m);font-size:12.5px;outline:none;transition:border-color .1s}
        .finput:focus{border-color:var(--ac)}
        .finput::placeholder{color:var(--tx3)}

        /* buttons */
        .bprimary{width:100%;padding:10px;border-radius:var(--r);background:var(--ac);border:none;color:#fff;font-family:var(--f);font-size:13.5px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:7px;transition:all .12s}
        .bprimary:hover:not(:disabled){background:var(--ac2)}
        .bprimary:disabled{opacity:.35;cursor:not-allowed}
        .bload{background:var(--s3)!important;color:var(--tx2)!important;border:1px solid var(--bd2)!important}
        .spin-sm{width:14px;height:14px;border:2px solid rgba(255,255,255,.2);border-top-color:#fff;border-radius:50%;animation:spin .6s linear infinite;flex-shrink:0}
        .bload .spin-sm{border-top-color:var(--ac)}

        /* progress */
        .prog-file-name{font-size:11.5px;color:var(--tx3);font-family:var(--m);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:4px 0 2px}
        .empty{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:36px;gap:8px}
        .empty-ic{font-size:26px;color:var(--tx3);font-weight:300}
        .empty-tx{color:var(--tx3);font-size:13px}
        .prog-inner{display:flex;flex-direction:column;gap:11px}
        .stage-p{display:flex;align-items:center;gap:10px;padding:12px 13px;border-radius:var(--r);background:var(--s2);border:1px solid var(--bd)}
        .s-emoji{font-size:18px;flex-shrink:0}
        .s-text{flex:1;min-width:0}
        .s-name{font-size:13px;font-weight:600}
        .s-msg{font-size:11.5px;color:var(--tx2);margin-top:2px}
        .stage-completed{border-color:rgba(34,197,94,.2)!important;background:rgba(34,197,94,.05)!important}
        .stage-failed{border-color:rgba(239,68,68,.2)!important;background:rgba(239,68,68,.05)!important}
        .ocrb{display:flex;flex-direction:column;gap:5px}
        .ocr-row{display:flex;justify-content:space-between;font-size:12px;color:var(--tx2)}
        .ocr-pct{font-family:var(--m);font-weight:600;color:var(--ac);font-size:12px}
        .ptrack{height:3px;background:var(--s3);border-radius:99px;overflow:hidden}
        .pfill{height:100%;background:linear-gradient(90deg,var(--ac),var(--ac2));border-radius:99px;transition:width .3s ease}
        .ocr-pg{font-size:11px;color:var(--tx3);font-family:var(--m)}
        .mlist{display:flex;flex-direction:column;gap:3px}
        .mrow{display:flex;gap:8px;align-items:flex-start;padding:7px 10px;background:var(--s2);border-radius:7px}
        .mk{font-size:10px;font-weight:600;color:var(--tx3);text-transform:uppercase;letter-spacing:.5px;min-width:32px;padding-top:1px;flex-shrink:0}
        .mv{font-family:var(--m);font-size:11px;color:var(--tx2);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .mrow-err .mv{color:var(--red);font-family:var(--f);font-size:12px;white-space:normal}

        /* result */
        .rcard{width:100%}
        .tabs{display:flex;gap:2px;background:var(--s3);padding:3px;border-radius:8px;margin-left:auto}
        .tab{padding:5px 13px;border-radius:6px;border:none;background:transparent;color:var(--tx2);font-family:var(--f);font-size:12.5px;font-weight:500;cursor:pointer;transition:all .1s}
        .tab:hover{color:var(--tx)}
        .tab-on{background:var(--s1)!important;color:var(--tx)!important;box-shadow:0 1px 3px rgba(0,0,0,.35)}
        .pdf-wrap{height:680px}
        .pdf-frame{width:100%;height:100%;border:none;background:var(--s2)}
        .rlayout{display:flex;height:520px}
        .psidebar{width:184px;min-width:184px;border-right:1px solid var(--bd);overflow-y:auto;padding:4px 6px}
        .plist{display:flex;flex-direction:column;gap:1px}
        .pbtn{width:100%;text-align:left;padding:7px 9px;border-radius:7px;border:none;background:transparent;cursor:pointer;display:flex;flex-direction:column;gap:2px;transition:all .1s}
        .pbtn:hover{background:var(--s2)}
        .pbtn-on{background:var(--s3)!important}
        .pnum{font-family:var(--m);font-size:10px;color:var(--ac);font-weight:600}
        .psnip{font-size:10.5px;color:var(--tx3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
        .pbtn-on .psnip{color:var(--tx2)}
        .pviewer{flex:1;display:flex;flex-direction:column;min-width:0}
        .pvtop{display:flex;align-items:center;justify-content:space-between;padding:9px 14px;border-bottom:1px solid var(--bd);background:var(--s2)}
        .pvlabel{font-family:var(--m);font-size:11px;color:var(--tx2)}
        .bcopy{padding:4px 11px;border-radius:6px;background:var(--s3);border:1px solid var(--bd2);color:var(--tx2);cursor:pointer;font-size:12px;transition:all .1s;font-family:var(--f);font-weight:500}
        .bcopy:hover{border-color:var(--ac);color:var(--ac)}
        .ptext{flex:1;overflow-y:auto;padding:18px;font-size:13.5px;line-height:1.85;color:var(--tx2);white-space:pre-wrap;font-family:var(--f);font-weight:400}

        ::-webkit-scrollbar{width:4px;height:4px}
        ::-webkit-scrollbar-track{background:transparent}
        ::-webkit-scrollbar-thumb{background:var(--bd2);border-radius:4px}
        ::-webkit-scrollbar-thumb:hover{background:var(--bd)}
      `}</style>
    </div>
  );
}