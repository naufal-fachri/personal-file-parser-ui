"use client";

import { useState, useRef, useCallback, useEffect } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8002";
const MAX_FILES = 5;

type Stage = "idle" | "reading" | "extraction" | "chunking" | "upserting" | "uploading" | "fetching" | "completed" | "failed";
type Theme = "dark" | "light";

interface ProgressEvent {
  stage: Stage; status: string; message: string;
  percent?: number; completed_pages?: number; total_pages?: number;
  file_metadata?: { file_name: string; file_id: string; file_url?: string; file_type?: string; };
  success?: boolean; error?: string | null;
}
interface OcrPage { page_index: number; text: string; }
interface OcrResult { status: boolean; file_id: string; total_pages: number; pages: OcrPage[]; }

type FileType = "pdf" | "word" | "image" | "presentation" | "unknown";

interface FileJob {
  id: string;
  file: File;
  fileType: FileType;
  stage: Stage;
  progress: ProgressEvent | null;
  logs: ProgressEvent[];
  ocrResult: OcrResult | null;
  previewUrl: string | null;
}

const STAGE_CFG: Record<string, { label: string; icon: string; order: number }> = {
  reading:    { label: "Reading file",       icon: "◇", order: 1 },
  extraction: { label: "Extracting content", icon: "◈", order: 2 },
  fetching:   { label: "Fetching result",    icon: "↓", order: 3 },
  chunking:   { label: "Chunking",           icon: "▤", order: 4 },
  upserting:  { label: "Indexing vectors",   icon: "◉", order: 5 },
  uploading:  { label: "Uploading to MinIO", icon: "△", order: 6 },
  completed:  { label: "Done",               icon: "●", order: 7 },
  failed:     { label: "Failed",             icon: "✕", order: 7 },
};

const STAGES_DOC = ["reading","extraction","fetching","chunking","upserting","uploading","completed"];
const STAGES_UPLOAD = ["reading","uploading","completed"];

let _jobCounter = 0;
function makeId() { return `job-${++_jobCounter}-${Date.now()}`; }

function getFileType(name: string): FileType {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".doc") || lower.endsWith(".docx")) return "word";
  if (/\.(jpe?g|png|gif|bmp|webp|svg|tiff?)$/i.test(lower)) return "image";
  if (lower.endsWith(".ppt") || lower.endsWith(".pptx")) return "presentation";
  return "unknown";
}

function getStagesForJob(job: FileJob): string[] {
  if (job.fileType === "image" || job.fileType === "presentation") return STAGES_UPLOAD;
  return STAGES_DOC;
}

function getFileTypeLabel(ft: FileType): string {
  switch (ft) {
    case "pdf": return "PDF";
    case "word": return "WORD";
    case "image": return "IMAGE";
    case "presentation": return "PPTX";
    default: return "FILE";
  }
}

function getFileTypeIcon(ft: FileType): string {
  switch (ft) {
    case "pdf": return "▧";
    case "word": return "▨";
    case "image": return "▣";
    case "presentation": return "▦";
    default: return "▫";
  }
}

type ViewerTab = "text" | "preview";

// Which tabs are available for each file type
function getAvailableTabs(job: FileJob): ViewerTab[] {
  const tabs: ViewerTab[] = [];
  // All file types get a preview tab (pdf iframe, image, or info card)
  if (job.previewUrl) tabs.push("preview");
  // Documents get extracted text tab
  if (job.ocrResult) tabs.push("text");
  return tabs;
}

function getPreviewTabLabel(ft: FileType): string {
  switch (ft) {
    case "pdf": return "PDF Preview";
    case "image": return "Image Preview";
    case "presentation": return "Presentation Info";
    default: return "Preview";
  }
}

export default function Home() {
  const [jobs, setJobs] = useState<FileJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [userId, setUserId] = useState("user_001");
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeTab, setActiveTab] = useState<ViewerTab | null>(null);
  const [selectedPage, setSelectedPage] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activePanel, setActivePanel] = useState<"files"|"progress">("files");
  const [theme, setTheme] = useState<Theme>("dark");
  const [imageZoom, setImageZoom] = useState(100);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<boolean>(false);

  const selectedJob = jobs.find(j => j.id === selectedJobId) ?? jobs[0] ?? null;

  useEffect(() => {
    const saved = typeof window !== "undefined" ? localStorage.getItem("fp-theme") : null;
    if (saved === "light" || saved === "dark") setTheme(saved);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(prev => {
      const next = prev === "dark" ? "light" : "dark";
      localStorage.setItem("fp-theme", next);
      return next;
    });
  }, []);

  const updateJob = useCallback((id: string, updater: (j: FileJob) => FileJob) => {
    setJobs(prev => prev.map(j => j.id === id ? updater(j) : j));
  }, []);

  const addFiles = useCallback((newFiles: File[]) => {
    setJobs(prev => {
      const slots = MAX_FILES - prev.length;
      if (slots <= 0) return prev;
      const toAdd = newFiles.slice(0, slots).map(file => {
        const ft = getFileType(file.name);
        return {
          id: makeId(),
          file,
          fileType: ft,
          stage: "idle" as Stage,
          progress: null,
          logs: [],
          ocrResult: null,
          previewUrl: URL.createObjectURL(file),
        };
      });
      return [...prev, ...toAdd];
    });
  }, []);

  const removeJob = useCallback((id: string) => {
    setJobs(prev => {
      const job = prev.find(j => j.id === id);
      if (job?.previewUrl) URL.revokeObjectURL(job.previewUrl);
      return prev.filter(j => j.id !== id);
    });
    setSelectedJobId(prev => prev === id ? null : prev);
  }, []);

  const resetAll = useCallback(() => {
    abortRef.current = true;
    setJobs(prev => { prev.forEach(j => { if (j.previewUrl) URL.revokeObjectURL(j.previewUrl); }); return []; });
    setSelectedJobId(null);
    setIsProcessing(false);
    setActiveTab(null);
    setSelectedPage(0);
    setActivePanel("files");
    setImageZoom(100);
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
          if (!abortRef.current) updateJob(jobId, j => ({ ...j, ocrResult: data }));
          return;
        } else if (res.status === 202) {
          await new Promise(r => setTimeout(r, delayMs));
        } else { return; }
      } catch { return; }
    }
  };

  const processJob = async (job: FileJob) => {
    if (abortRef.current) return;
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
            updateJob(job.id, j => ({ ...j, stage: evt.stage, progress: evt, logs: [...j.logs, evt] }));
            if (evt.stage === "completed" && evt.file_metadata?.file_id) {
              fetchOcr(evt.file_metadata.file_id, job.id);
            }
          } catch { /* */ }
        }
      }
    } catch {
      if (!abortRef.current) updateJob(job.id, j => ({ ...j, stage: "failed" }));
    }
  };

  const handleUploadAll = async () => {
    const pending = jobs.filter(j => j.stage === "idle");
    if (!pending.length || isProcessing) return;
    abortRef.current = false;
    setIsProcessing(true);
    setSelectedJobId(pending[0].id);
    setActivePanel("progress");
    await Promise.all(pending.map(job => processJob(job)));
    setIsProcessing(false);
  };

  const fmtSize = (b: number) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b/1024).toFixed(1)} KB` : `${(b/1048576).toFixed(1)} MB`;

  const getStatus = (stage: string, job: FileJob): "done"|"active"|"pending"|"failed" => {
    const stages = getStagesForJob(job);
    if (job.stage === "idle") return "pending";

    const stageOrder = (s: string) => stages.indexOf(s);
    const currentIdx = stageOrder(job.stage);
    const targetIdx = stageOrder(stage);

    if (job.stage === "failed") {
      const last = job.logs.findLast(l => l.stage !== "failed")?.stage ?? "reading";
      const lastIdx = stageOrder(last);
      return targetIdx < lastIdx ? "done" : targetIdx === lastIdx ? "failed" : "pending";
    }
    if (job.stage === "completed") return "done";
    return targetIdx < currentIdx ? "done" : targetIdx === currentIdx ? "active" : "pending";
  };

  const isDocument = (job: FileJob) => job.fileType === "pdf" || job.fileType === "word";
  const isActive = (job: FileJob) => !["idle","completed","failed"].includes(job.stage);
  const pendingCount = jobs.filter(j => j.stage === "idle").length;
  const doneCount = jobs.filter(j => j.stage === "completed").length;

  const getExtractionLabel = (job: FileJob) => {
    if (job.fileType === "pdf") return "OCR Extraction";
    if (job.fileType === "word") return "Word Extraction";
    return "Extraction";
  };

  const showExtractionProgress = (job: FileJob) => {
    return isDocument(job) && job.stage === "extraction" && (job.progress?.percent ?? -1) >= 0;
  };

  // Auto-select best tab when job changes or completes
  useEffect(() => {
    setSelectedPage(0);
    setImageZoom(100);
    if (!selectedJob) { setActiveTab(null); return; }
    const tabs = getAvailableTabs(selectedJob);
    if (tabs.includes("text")) setActiveTab("text");
    else if (tabs.includes("preview")) setActiveTab("preview");
    else setActiveTab(null);
  }, [selectedJobId]);

  // When ocrResult arrives, switch to text tab if available
  useEffect(() => {
    if (selectedJob?.ocrResult && activeTab !== "text") {
      setActiveTab("text");
    }
  }, [selectedJob?.ocrResult]);

  return (
    <div className={`shell theme-${theme}`}>

      {/* ── Sidebar ── */}
      {sidebarOpen && (
        <aside className="sidebar">
          <div className="sb-head">
            <div className="brand">
              <div className="brand-logo">FP</div>
              <div>
                <div className="brand-name">FileParser</div>
                <div className="brand-sub">Document Intelligence</div>
              </div>
            </div>
            <button className="sb-toggle" onClick={() => setSidebarOpen(false)} title="Collapse sidebar">◁</button>
          </div>

          <div className="panel-tabs">
            <button className={`ptab ${activePanel === "files" ? "ptab-on" : ""}`} onClick={() => setActivePanel("files")}>
              <span className="ptab-icon">↑</span> Files
              <span className="ptab-count">{jobs.length}/{MAX_FILES}</span>
            </button>
            <button className={`ptab ${activePanel === "progress" ? "ptab-on" : ""}`} onClick={() => setActivePanel("progress")}>
              <span className="ptab-icon">◎</span> Progress
              {selectedJob && isActive(selectedJob) && <span className="ptab-live" />}
            </button>
          </div>

          {/* Files panel */}
          {activePanel === "files" && (
            <div className="sb-panel">
              {jobs.length < MAX_FILES && (
                <div
                  className={`dz ${isDragging ? "dz-over" : ""}`}
                  onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <input ref={fileInputRef} type="file" accept=".pdf,.docx,.doc,.pptx,.ppt,.jpg,.jpeg,.png,.gif,.bmp,.webp,.svg,.tiff,.tif"
                    className="sr-only" multiple
                    onChange={e => e.target.files && addFiles(Array.from(e.target.files))} />
                  <div className="dzph">
                    <div className="dz-arrow">↑</div>
                    <div className="dz-txt">Drop or <span className="dz-link">browse</span></div>
                    <div className="dz-hint">PDF, DOCX, DOC, PPTX, Images</div>
                  </div>
                </div>
              )}

              {jobs.length > 0 && (
                <div className="flist">
                  {jobs.map(job => (
                    <div
                      key={job.id}
                      className={`fitem ${selectedJob?.id === job.id ? "fitem-sel" : ""} fitem-${job.stage}`}
                      onClick={() => setSelectedJobId(job.id)}
                    >
                      <span className="ftype-icon">{getFileTypeIcon(job.fileType)}</span>
                      <div className="finfo">
                        <div className="fname">{job.file.name}</div>
                        <div className="fmeta">
                          <span className="fsize">{fmtSize(job.file.size)}</span>
                          <span className="ftype-badge-sm">{getFileTypeLabel(job.fileType)}</span>
                          {job.stage !== "idle" && (
                            <span className={`fstage-tag fstage-${job.stage}`}>
                              {STAGE_CFG[job.stage]?.icon} {job.stage}
                            </span>
                          )}
                        </div>
                      </div>
                      {isActive(job) && <span className="f-spinner" />}
                      {job.stage === "completed" && <span className="f-done">✓</span>}
                      {job.stage === "failed" && <span className="f-fail">✕</span>}
                      {job.stage === "idle" && !isProcessing && (
                        <button className="frmv" onClick={e => { e.stopPropagation(); removeJob(job.id); }}>✕</button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="field">
                <label className="flabel">User ID</label>
                <input className="finput" value={userId} onChange={e => setUserId(e.target.value)} placeholder="user_001" />
              </div>

              <button
                className={`bprimary ${isProcessing ? "bload" : ""}`}
                disabled={pendingCount === 0 || isProcessing}
                onClick={handleUploadAll}
              >
                {isProcessing
                  ? <><span className="spin-sm" />Processing {doneCount + 1}/{jobs.length}</>
                  : <>↑ Extract {pendingCount} File{pendingCount !== 1 ? "s" : ""}</>}
              </button>
            </div>
          )}

          {/* Progress panel */}
          {activePanel === "progress" && (
            <div className="sb-panel">
              {!selectedJob || selectedJob.stage === "idle" ? (
                <div className="empty"><div className="empty-ic">○</div><p className="empty-tx">Waiting for upload</p></div>
              ) : (
                <div className="prog-inner">
                  <div className="prog-file-header">
                    <span className="prog-file-type-badge">
                      {getFileTypeLabel(selectedJob.fileType)}
                    </span>
                    <span className="prog-file-name">{selectedJob.file.name}</span>
                  </div>

                  <div className="pipeline">
                    {getStagesForJob(selectedJob).map(stage => {
                      const st = getStatus(stage, selectedJob);
                      const cfg = STAGE_CFG[stage];
                      const label = stage === "extraction" ? getExtractionLabel(selectedJob) : cfg.label;
                      return (
                        <div key={stage} className={`ps ps-${st}`}>
                          <div className={`pi ${st === "active" ? "pi-pulse" : ""}`}>
                            {st === "done" && <span className="pi-ok">✓</span>}
                            {st === "active" && <span className="pi-dot pi-active" />}
                            {st === "failed" && <span className="pi-fail">✕</span>}
                            {st === "pending" && <span className="pi-dot" />}
                          </div>
                          <span className="ps-label">{label}</span>
                          {st === "active" && <span className="ps-spin" />}
                        </div>
                      );
                    })}
                  </div>

                  <div className={`stage-p stage-${selectedJob.stage}`}>
                    <div className="s-text">
                      <div className="s-name">
                        {selectedJob.stage === "extraction"
                          ? getExtractionLabel(selectedJob)
                          : STAGE_CFG[selectedJob.stage]?.label}
                      </div>
                      <div className="s-msg">{selectedJob.progress?.message}</div>
                    </div>
                    {isActive(selectedJob) && <span className="spin-sm ml-auto" />}
                  </div>

                  {showExtractionProgress(selectedJob) && (
                    <div className="ocrb">
                      <div className="ocr-row">
                        <span>{selectedJob.fileType === "pdf" ? "OCR" : "Parsing"}</span>
                        <span className="ocr-pct">{Math.round(selectedJob.progress?.percent ?? 0)}%</span>
                      </div>
                      <div className="ptrack">
                        <div className="pfill" style={{ width: `${selectedJob.progress?.percent ?? 0}%` }} />
                      </div>
                      {(selectedJob.progress?.total_pages ?? 0) > 0 && (
                        <div className="ocr-pg">
                          {selectedJob.fileType === "pdf" ? "Page" : "Pages processed"}{" "}
                          {selectedJob.progress?.completed_pages} / {selectedJob.progress?.total_pages}
                        </div>
                      )}
                    </div>
                  )}

                  {selectedJob.progress?.file_metadata && (selectedJob.stage === "completed" || selectedJob.stage === "failed") && (
                    <div className="mlist">
                      <div className="mrow"><span className="mk">File</span><span className="mv">{selectedJob.progress.file_metadata.file_name}</span></div>
                      <div className="mrow"><span className="mk">Type</span><span className="mv">{selectedJob.progress.file_metadata.file_type ?? getFileTypeLabel(selectedJob.fileType)}</span></div>
                      <div className="mrow"><span className="mk">ID</span><span className="mv mono">{selectedJob.progress.file_metadata.file_id?.slice(0, 20)}…</span></div>
                      {selectedJob.progress.file_metadata.file_url && (
                        <div className="mrow"><span className="mk">URL</span><span className="mv mono truncate">{selectedJob.progress.file_metadata.file_url}</span></div>
                      )}
                      {selectedJob.progress.error && (
                        <div className="mrow mrow-err"><span className="mk">Error</span><span className="mv">{selectedJob.progress.error}</span></div>
                      )}
                    </div>
                  )}

                  {selectedJob.logs.length > 0 && (
                    <div className="logp">
                      <div className="log-title">Stream Log</div>
                      <div className="log-list">
                        {selectedJob.logs.map((l, i) => (
                          <div key={i} className={`le ${l.stage === "failed" || l.status === "error" ? "le-err" : l.stage === "completed" ? "le-ok" : ""}`}>
                            <span className="le-tag">{l.stage}</span>
                            <span className="le-msg">{l.message}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="sfooter">
            <div className="uchip"><div className="uav">N</div><span>{userId}</span></div>
            {jobs.length > 0 && (
              <button className="btn-reset" onClick={resetAll}>Clear All</button>
            )}
          </div>
        </aside>
      )}

      {/* ── Main viewer area ── */}
      <main className="main">
        <header className="mhdr">
          <div className="mhdr-left">
            {!sidebarOpen && (
              <>
                <button className="sb-open-btn" onClick={() => setSidebarOpen(true)} title="Open sidebar">
                  <span className="hamburger"><span/><span/><span/></span>
                </button>
                <div className="mhdr-brand">
                  <span className="mhdr-logo">FP</span>
                  <span className="mhdr-title">FileParser</span>
                </div>
              </>
            )}
            {selectedJob && (selectedJob.previewUrl || selectedJob.ocrResult) && (
              <div className="viewer-tabs">
                {selectedJob.ocrResult && (
                  <button className={`vtab ${activeTab === "text" ? "vtab-on" : ""}`} onClick={() => setActiveTab("text")}>
                    Extracted Text
                  </button>
                )}
                {selectedJob.previewUrl && (
                  <button className={`vtab ${activeTab === "preview" ? "vtab-on" : ""}`} onClick={() => setActiveTab("preview")}>
                    {getPreviewTabLabel(selectedJob.fileType)}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="mhdr-right">
            <button className="theme-btn" onClick={toggleTheme} title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}>
              {theme === "dark" ? "☀" : "☾"}
            </button>
          </div>
        </header>

        <div className="viewer-area">
          {(() => {
            const hasContent = selectedJob && (selectedJob.previewUrl || selectedJob.ocrResult);
            const isJobActive = selectedJob && !["idle","completed","failed"].includes(selectedJob.stage);

            // ── Preview tab ──
            if (activeTab === "preview" && selectedJob?.previewUrl) {
              // PDF: iframe
              if (selectedJob.fileType === "pdf") {
                return (
                  <div className="pdf-wrap">
                    <iframe src={selectedJob.previewUrl} title="PDF" className="pdf-frame" />
                  </div>
                );
              }

              // Image: zoomable viewer
              if (selectedJob.fileType === "image") {
                return (
                  <div className="img-viewer">
                    <div className="img-toolbar">
                      <span className="img-name">{selectedJob.file.name}</span>
                      <span className="img-size">{fmtSize(selectedJob.file.size)}</span>
                      <div className="img-zoom-controls">
                        <button className="img-zoom-btn" onClick={() => setImageZoom(z => Math.max(25, z - 25))} title="Zoom out">−</button>
                        <span className="img-zoom-val">{imageZoom}%</span>
                        <button className="img-zoom-btn" onClick={() => setImageZoom(z => Math.min(400, z + 25))} title="Zoom in">+</button>
                        <button className="img-zoom-btn" onClick={() => setImageZoom(100)} title="Reset zoom">⟳</button>
                      </div>
                      <a href={selectedJob.previewUrl} download={selectedJob.file.name} className="img-dl-btn" title="Download">↓ Download</a>
                    </div>
                    <div className="img-canvas">
                      <img
                        src={selectedJob.previewUrl}
                        alt={selectedJob.file.name}
                        className="img-preview"
                        style={{ width: `${imageZoom}%`, maxWidth: `${imageZoom}%` }}
                        draggable={false}
                      />
                    </div>
                  </div>
                );
              }

              // Presentation: info card with download
              if (selectedJob.fileType === "presentation") {
                const typeLabel = "Presentation";
                const ext = selectedJob.file.name.split(".").pop()?.toUpperCase() ?? "";
                return (
                  <div className="file-info-viewer">
                    <div className="fi-card">
                      <div className="fi-icon">{getFileTypeIcon(selectedJob.fileType)}</div>
                      <div className="fi-name">{selectedJob.file.name}</div>
                      <div className="fi-details">
                        <span className="fi-badge">{ext}</span>
                        <span className="fi-size">{fmtSize(selectedJob.file.size)}</span>
                        <span className="fi-type">{typeLabel}</span>
                      </div>
                      {selectedJob.stage === "completed" && selectedJob.progress?.file_metadata?.file_url && (
                        <div className="fi-status fi-status-ok">✓ Uploaded successfully</div>
                      )}
                      {selectedJob.stage === "failed" && (
                        <div className="fi-status fi-status-err">✕ Processing failed</div>
                      )}
                      {isActive(selectedJob) && (
                        <div className="fi-status fi-status-active">
                          <span className="spin-sm" /> Processing...
                        </div>
                      )}
                      <div className="fi-actions">
                        <a href={selectedJob.previewUrl} download={selectedJob.file.name} className="fi-dl-btn">↓ Download Original</a>
                        {selectedJob.stage === "completed" && selectedJob.progress?.file_metadata?.file_url && (
                          <a href={selectedJob.progress.file_metadata.file_url} target="_blank" rel="noopener noreferrer" className="fi-link-btn">
                            Open MinIO URL
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              }
            }

            // ── Extracted text tab ──
            if (activeTab === "text" && selectedJob?.ocrResult) {
              return (
                <div className="rlayout">
                  <div className="psidebar">
                    <div className="pg-title">Pages</div>
                    <div className="plist">
                      {(selectedJob.ocrResult.pages ?? []).map(page => (
                        <button key={page.page_index} className={`pbtn ${selectedPage === page.page_index ? "pbtn-on" : ""}`} onClick={() => setSelectedPage(page.page_index)}>
                          <span className="pnum">{page.page_index + 1}</span>
                          <span className="psnip">{page.text.slice(0, 60).trim()}…</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="pviewer">
                    <div className="pvtop">
                      <span className="pvlabel">Page {selectedPage + 1} / {selectedJob.ocrResult.total_pages}</span>
                      <span className="pvfile">{selectedJob.file.name}</span>
                      <button className="bcopy" onClick={() => navigator.clipboard.writeText((selectedJob.ocrResult!.pages ?? [])[selectedPage]?.text ?? "")}>Copy</button>
                    </div>
                    <div className="ptext">{(selectedJob.ocrResult.pages ?? [])[selectedPage]?.text ?? ""}</div>
                  </div>
                </div>
              );
            }

            // ── Active job, no content yet ──
            if (isJobActive) {
              return (
                <div className="viewer-empty">
                  <span className="ve-spinner" />
                  <div className="ve-title">Processing {selectedJob!.file.name}</div>
                  <div className="ve-sub">
                    {STAGE_CFG[selectedJob!.stage]?.icon} {selectedJob!.stage === "extraction" ? getExtractionLabel(selectedJob!) : STAGE_CFG[selectedJob!.stage]?.label}
                    {selectedJob!.progress?.message ? ` — ${selectedJob!.progress.message}` : ""}
                  </div>
                  {showExtractionProgress(selectedJob!) && (
                    <div className="ve-progress">
                      <div className="ve-ptrack">
                        <div className="ve-pfill" style={{ width: `${selectedJob!.progress?.percent ?? 0}%` }} />
                      </div>
                      <span className="ve-ppct">{Math.round(selectedJob!.progress?.percent ?? 0)}%</span>
                    </div>
                  )}
                  {/* Quick preview while processing */}
                  {selectedJob!.previewUrl && (selectedJob!.fileType === "pdf" || selectedJob!.fileType === "image") && (
                    <button className="ve-pdf-btn" onClick={() => setActiveTab("preview")}>
                      View {selectedJob!.fileType === "pdf" ? "PDF" : "image"} while waiting
                    </button>
                  )}
                </div>
              );
            }

            // ── No content at all ──
            if (!hasContent) {
              return (
                <div className="viewer-empty">
                  <div className="ve-icon">◇</div>
                  <div className="ve-title">No document to display</div>
                  <div className="ve-sub">Upload and extract files from the sidebar to preview results here</div>
                </div>
              );
            }

            // ── Idle with preview available ──
            if (selectedJob && selectedJob.stage === "idle" && selectedJob.previewUrl) {
              // Show preview for images even before processing
              if (selectedJob.fileType === "image") {
                return (
                  <div className="img-viewer">
                    <div className="img-toolbar">
                      <span className="img-name">{selectedJob.file.name}</span>
                      <span className="img-size">{fmtSize(selectedJob.file.size)}</span>
                      <div className="img-zoom-controls">
                        <button className="img-zoom-btn" onClick={() => setImageZoom(z => Math.max(25, z - 25))}>−</button>
                        <span className="img-zoom-val">{imageZoom}%</span>
                        <button className="img-zoom-btn" onClick={() => setImageZoom(z => Math.min(400, z + 25))}>+</button>
                        <button className="img-zoom-btn" onClick={() => setImageZoom(100)}>⟳</button>
                      </div>
                    </div>
                    <div className="img-canvas">
                      <img src={selectedJob.previewUrl} alt={selectedJob.file.name} className="img-preview" style={{ width: `${imageZoom}%`, maxWidth: `${imageZoom}%` }} draggable={false} />
                    </div>
                  </div>
                );
              }
              // Show PDF preview before processing
              if (selectedJob.fileType === "pdf") {
                return (
                  <div className="pdf-wrap">
                    <iframe src={selectedJob.previewUrl} title="PDF" className="pdf-frame" />
                  </div>
                );
              }
              // Word/PPTX idle state
              return (
                <div className="viewer-empty">
                  <div className="ve-icon">{getFileTypeIcon(selectedJob.fileType)}</div>
                  <div className="ve-title">{selectedJob.file.name}</div>
                  <div className="ve-sub">{fmtSize(selectedJob.file.size)} · {getFileTypeLabel(selectedJob.fileType)} · Ready to extract</div>
                </div>
              );
            }

            // Has content but no tab selected
            return (
              <div className="viewer-empty">
                <div className="ve-icon">◇</div>
                <div className="ve-title">{selectedJob!.file.name}</div>
                <div className="ve-sub">Select a tab above to view the document</div>
              </div>
            );
          })()}
        </div>
      </main>

      <style jsx global>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,300;0,9..40,400;0,9..40,500;0,9..40,600;0,9..40,700;1,9..40,400&family=JetBrains+Mono:wght@400;500;600&display=swap');
        *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}

        .theme-dark {
          --bg:#000;--s1:#0a0a0a;--s2:#111;--s3:#1a1a1a;--s4:#222;
          --bd:#1e1e1e;--bd2:#2a2a2a;--bd3:#383838;
          --acc:#fff;--acc-dim:rgba(255,255,255,.6);--acc-mute:rgba(255,255,255,.08);--acc-mute2:rgba(255,255,255,.04);
          --tx:#eeeeee;--tx2:#aaaaaa;--tx3:#666;--tx4:#3a3a3a;
          --ok:#d0d0d0;--err:#999;
          --bar-fill:#fff;--bar-track:#1a1a1a;
          --inv:#fff;--inv-tx:#000;
          --checker1:#1a1a1a;--checker2:#222;
        }
        .theme-light {
          --bg:#f2f2f2;--s1:#ffffff;--s2:#f7f7f7;--s3:#ebebeb;--s4:#ddd;
          --bd:#dedede;--bd2:#cccccc;--bd3:#bbbbbb;
          --acc:#000;--acc-dim:rgba(0,0,0,.55);--acc-mute:rgba(0,0,0,.06);--acc-mute2:rgba(0,0,0,.03);
          --tx:#0a0a0a;--tx2:#444;--tx3:#777;--tx4:#aaa;
          --ok:#222;--err:#555;
          --bar-fill:#000;--bar-track:#e0e0e0;
          --inv:#000;--inv-tx:#fff;
          --checker1:#e8e8e8;--checker2:#f2f2f2;
        }

        :root{
          --f:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
          --m:'JetBrains Mono','SF Mono','Fira Code',monospace;
          --r:8px;--r2:10px;--sidebar-w:320px;
          --transition:0.2s cubic-bezier(0.4,0,0.2,1);
        }

        html,body{height:100%;background:var(--bg);color:var(--tx);font-family:var(--f);font-size:13.5px;line-height:1.55;-webkit-font-smoothing:antialiased}
        .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
        .mono{font-family:var(--m)!important;font-size:11px!important}
        .truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .ml-auto{margin-left:auto}
        .shell{display:flex;height:100vh;overflow:hidden;transition:background var(--transition)}

        /* ═══ SIDEBAR ═══ */
        .sidebar{
          width:var(--sidebar-w);min-width:var(--sidebar-w);
          background:var(--s1);border-right:1px solid var(--bd);
          display:flex;flex-direction:column;overflow:hidden;
          animation:sbSlideIn var(--transition) ease forwards;
        }
        @keyframes sbSlideIn{from{width:0;min-width:0;opacity:0}to{width:var(--sidebar-w);min-width:var(--sidebar-w);opacity:1}}

        .sb-head{display:flex;align-items:center;justify-content:space-between;padding:14px 12px;border-bottom:1px solid var(--bd);min-height:56px}
        .brand{display:flex;align-items:center;gap:10px;overflow:hidden}
        .brand-logo{width:28px;height:28px;border-radius:6px;background:var(--inv);color:var(--inv-tx);font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;letter-spacing:-.3px}
        .brand-name{font-size:14px;font-weight:600;letter-spacing:-.4px;white-space:nowrap;color:var(--tx)}
        .brand-sub{font-size:9px;color:var(--tx3);text-transform:uppercase;letter-spacing:1px;margin-top:1px;white-space:nowrap}
        .sb-toggle{background:none;border:1px solid var(--bd2);color:var(--tx3);width:28px;height:28px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:11px;transition:all .15s;flex-shrink:0}
        .sb-toggle:hover{border-color:var(--tx2);color:var(--tx)}

        .panel-tabs{display:flex;border-bottom:1px solid var(--bd);background:var(--s2)}
        .ptab{flex:1;padding:10px 12px;background:none;border:none;color:var(--tx3);font-family:var(--f);font-size:12px;font-weight:500;cursor:pointer;display:flex;align-items:center;gap:6px;justify-content:center;transition:all .12s;border-bottom:2px solid transparent}
        .ptab:hover{color:var(--tx2);background:var(--acc-mute2)}
        .ptab-on{color:var(--tx)!important;border-bottom-color:var(--acc)!important;background:var(--acc-mute2)}
        .ptab-icon{font-size:13px}
        .ptab-count{font-family:var(--m);font-size:10px;color:var(--tx3);background:var(--s3);padding:1px 5px;border-radius:4px}
        .ptab-live{width:6px;height:6px;border-radius:50%;background:var(--tx);animation:pulse 1.4s ease-in-out infinite}
        @keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.3;transform:scale(.5)}}

        .sb-panel{flex:1;overflow-y:auto;padding:14px 12px;display:flex;flex-direction:column;gap:10px}

        .dz{border:1.5px dashed var(--bd2);border-radius:var(--r);padding:16px 12px;cursor:pointer;transition:all .15s;text-align:center}
        .dz:hover,.dz-over{border-color:var(--acc-dim);background:var(--acc-mute)}
        .dzph{display:flex;flex-direction:column;align-items:center;gap:4px}
        .dz-arrow{font-size:18px;color:var(--tx3)}
        .dz-txt{font-size:12px;color:var(--tx2)}
        .dz-link{color:var(--tx);text-decoration:underline;text-underline-offset:2px}
        .dz-hint{font-size:10px;color:var(--tx3)}

        .flist{display:flex;flex-direction:column;gap:2px}
        .fitem{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:var(--r);border:1px solid var(--bd);background:var(--s2);cursor:pointer;transition:all .12s}
        .fitem:hover{border-color:var(--bd2);background:var(--s3)}
        .fitem-sel{border-color:var(--acc)!important;background:var(--acc-mute)!important}
        .ftype-icon{font-size:16px;flex-shrink:0;color:var(--tx2)}
        .finfo{flex:1;min-width:0}
        .fname{font-size:12px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--tx)}
        .fmeta{display:flex;align-items:center;gap:6px;margin-top:2px}
        .fsize{font-size:10px;color:var(--tx3);font-family:var(--m)}
        .ftype-badge-sm{font-family:var(--m);font-size:8px;color:var(--tx3);background:var(--s3);padding:1px 4px;border-radius:3px;letter-spacing:.3px}
        .fstage-tag{font-size:9px;color:var(--tx2);background:var(--s3);padding:1px 5px;border-radius:3px;font-family:var(--m);text-transform:uppercase;letter-spacing:.3px}
        .fstage-tag.fstage-completed{color:var(--ok)}
        .fstage-tag.fstage-failed{color:var(--err)}
        .f-spinner{width:12px;height:12px;border:1.5px solid var(--bd2);border-top-color:var(--acc);border-radius:50%;animation:spin .6s linear infinite;flex-shrink:0}
        .f-done{color:var(--ok);font-size:13px;font-weight:600;flex-shrink:0}
        .f-fail{color:var(--err);font-size:13px;flex-shrink:0}
        .frmv{background:none;border:none;color:var(--tx3);cursor:pointer;font-size:12px;padding:2px 4px;border-radius:4px;transition:all .1s;flex-shrink:0}
        .frmv:hover{color:var(--tx)}

        .field{display:flex;flex-direction:column;gap:4px}
        .flabel{font-size:9.5px;font-weight:600;color:var(--tx3);text-transform:uppercase;letter-spacing:.8px}
        .finput{padding:7px 10px;border-radius:var(--r);background:var(--s2);border:1px solid var(--bd2);color:var(--tx);font-family:var(--m);font-size:12px;outline:none;transition:border-color .1s}
        .finput:focus{border-color:var(--acc)}
        .finput::placeholder{color:var(--tx3)}

        .bprimary{width:100%;padding:9px;border-radius:var(--r);background:var(--inv);border:none;color:var(--inv-tx);font-family:var(--f);font-size:13px;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;transition:all .12s}
        .bprimary:hover:not(:disabled){opacity:.85}
        .bprimary:disabled{opacity:.25;cursor:not-allowed}
        .bload{background:var(--s3)!important;color:var(--tx2)!important;border:1px solid var(--bd2)!important}
        .spin-sm{width:12px;height:12px;border:1.5px solid var(--bd2);border-top-color:var(--acc);border-radius:50%;animation:spin .6s linear infinite;flex-shrink:0}
        @keyframes spin{to{transform:rotate(360deg)}}
        .btn-reset{background:none;border:1px solid var(--bd2);color:var(--tx3);padding:5px 10px;border-radius:var(--r);cursor:pointer;font-family:var(--f);font-size:11px;font-weight:500;transition:all .1s}
        .btn-reset:hover{border-color:var(--tx2);color:var(--tx)}

        .prog-file-header{display:flex;align-items:center;gap:8px;overflow:hidden}
        .prog-file-type-badge{font-family:var(--m);font-size:9px;font-weight:600;color:var(--tx2);background:var(--s3);padding:2px 6px;border-radius:4px;letter-spacing:.5px;flex-shrink:0;border:1px solid var(--bd2)}
        .prog-file-name{font-size:11px;color:var(--tx3);font-family:var(--m);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .empty{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:32px 16px;gap:6px}
        .empty-ic{font-size:22px;color:var(--tx4);font-weight:300}
        .empty-tx{color:var(--tx3);font-size:12px}
        .prog-inner{display:flex;flex-direction:column;gap:10px}
        .pipeline{display:flex;flex-direction:column;gap:1px}
        .ps{display:flex;align-items:center;gap:7px;padding:5px 6px;border-radius:6px;font-size:11.5px;color:var(--tx3);transition:all .12s}
        .ps-active{color:var(--tx);background:var(--acc-mute)}
        .ps-done{color:var(--tx2)}
        .ps-failed{color:var(--err)}
        .ps-pending{color:var(--tx3)}
        .pi{width:14px;height:14px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0}
        .pi-dot{width:5px;height:5px;border-radius:50%;background:var(--bd3)}
        .pi-active{background:var(--acc)}
        .pi-ok{font-size:9px;color:var(--ok);line-height:1}
        .pi-fail{font-size:9px;color:var(--err);line-height:1}
        .pi-pulse .pi-dot{animation:pulse 1.2s ease-in-out infinite}
        .ps-label{flex:1;line-height:1.3;color:inherit}
        .ps-spin{width:10px;height:10px;border:1.5px solid var(--bd2);border-top-color:var(--acc);border-radius:50%;animation:spin .6s linear infinite;margin-left:auto;flex-shrink:0}
        .stage-p{display:flex;align-items:center;gap:8px;padding:10px 11px;border-radius:var(--r);background:var(--s2);border:1px solid var(--bd)}
        .s-text{flex:1;min-width:0}
        .s-name{font-size:12px;font-weight:600;color:var(--tx)}
        .s-msg{font-size:11px;color:var(--tx2);margin-top:1px}
        .ocrb{display:flex;flex-direction:column;gap:4px}
        .ocr-row{display:flex;justify-content:space-between;font-size:11px;color:var(--tx2)}
        .ocr-pct{font-family:var(--m);font-weight:600;color:var(--tx);font-size:11px}
        .ptrack{height:2px;background:var(--bar-track);border-radius:99px;overflow:hidden}
        .pfill{height:100%;background:var(--bar-fill);border-radius:99px;transition:width .3s ease}
        .ocr-pg{font-size:10px;color:var(--tx3);font-family:var(--m)}
        .mlist{display:flex;flex-direction:column;gap:2px}
        .mrow{display:flex;gap:6px;align-items:flex-start;padding:6px 8px;background:var(--s2);border-radius:6px}
        .mk{font-size:9px;font-weight:600;color:var(--tx2);text-transform:uppercase;letter-spacing:.5px;min-width:28px;padding-top:1px;flex-shrink:0}
        .mv{font-family:var(--m);font-size:10.5px;color:var(--tx);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .mrow-err .mv{color:var(--err);font-family:var(--f);font-size:11px;white-space:normal}
        .logp{display:flex;flex-direction:column;gap:4px}
        .log-title{font-size:9px;font-weight:600;color:var(--tx3);text-transform:uppercase;letter-spacing:.8px}
        .log-list{overflow-y:auto;display:flex;flex-direction:column;gap:1px;max-height:140px}
        .le{padding:3px 6px;border-radius:4px;display:flex;flex-direction:column;gap:1px}
        .le-ok{color:var(--ok)}.le-err{color:var(--err)}
        .le-tag{font-family:var(--m);font-size:8.5px;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--tx2)}
        .le-ok .le-tag{color:var(--ok);opacity:.8}.le-err .le-tag{color:var(--err);opacity:.8}
        .le-msg{font-family:var(--m);font-size:9.5px;color:var(--tx2)}
        .le-ok .le-msg{color:var(--ok);opacity:.8}.le-err .le-msg{color:var(--err);opacity:.8}
        .sfooter{padding:10px 12px;border-top:1px solid var(--bd);margin-top:auto;display:flex;align-items:center;justify-content:space-between}
        .uchip{display:flex;align-items:center;gap:7px;font-size:11.5px;color:var(--tx2)}
        .uav{width:22px;height:22px;border-radius:50%;background:var(--s3);border:1px solid var(--bd2);display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:600;color:var(--tx);flex-shrink:0}

        /* ═══ MAIN ═══ */
        .main{flex:1;overflow-y:auto;display:flex;flex-direction:column;background:var(--bg);transition:background var(--transition)}
        .mhdr{display:flex;align-items:center;justify-content:space-between;padding:8px 20px;border-bottom:1px solid var(--bd);background:var(--s1);flex-shrink:0;gap:16px;min-height:48px}
        .mhdr-left{display:flex;align-items:center}
        .mhdr-right{display:flex;align-items:center;gap:10px}
        .mhdr-brand{display:flex;align-items:center;gap:10px}
        .mhdr-logo{width:28px;height:28px;border-radius:6px;background:var(--inv);color:var(--inv-tx);font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;letter-spacing:-.3px}
        .mhdr-title{font-size:15px;font-weight:700;letter-spacing:-.4px;color:var(--tx)}

        .sb-open-btn{background:none;border:1px solid var(--bd2);width:34px;height:34px;border-radius:var(--r);cursor:pointer;display:flex;align-items:center;justify-content:center;transition:all .15s;flex-shrink:0;margin-right:12px;padding:0}
        .sb-open-btn:hover{border-color:var(--tx2)}
        .hamburger{display:flex;flex-direction:column;gap:3px;width:14px}
        .hamburger span{display:block;height:1.5px;background:var(--tx2);border-radius:1px;transition:background .15s}
        .sb-open-btn:hover .hamburger span{background:var(--tx)}

        .theme-btn{width:34px;height:34px;border-radius:var(--r);background:var(--s2);border:1px solid var(--bd2);color:var(--tx);cursor:pointer;font-size:16px;display:flex;align-items:center;justify-content:center;transition:all .15s;flex-shrink:0}
        .theme-btn:hover{border-color:var(--tx2);background:var(--s3)}

        .viewer-tabs{display:flex;gap:1px;background:var(--s3);padding:3px;border-radius:var(--r)}
        .vtab{padding:5px 14px;border-radius:6px;border:none;background:transparent;color:var(--tx3);font-family:var(--f);font-size:12px;font-weight:500;cursor:pointer;transition:all .1s;white-space:nowrap}
        .vtab:hover{color:var(--tx)}
        .vtab-on{background:var(--s1)!important;color:var(--tx)!important;box-shadow:0 1px 3px rgba(0,0,0,.2)}

        .viewer-area{flex:1;display:flex;flex-direction:column;min-height:0}
        .viewer-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:var(--tx3);padding:40px}
        .ve-icon{font-size:32px;color:var(--tx4);margin-bottom:4px}
        .ve-title{font-size:15px;font-weight:600;color:var(--tx2)}
        .ve-sub{font-size:12px;color:var(--tx3);max-width:400px;text-align:center;line-height:1.6}
        .ve-spinner{width:24px;height:24px;border:2px solid var(--bd2);border-top-color:var(--acc);border-radius:50%;animation:spin .8s linear infinite;margin-bottom:8px}
        .ve-progress{display:flex;align-items:center;gap:10px;margin-top:8px;width:200px}
        .ve-ptrack{flex:1;height:3px;background:var(--bar-track);border-radius:99px;overflow:hidden}
        .ve-pfill{height:100%;background:var(--bar-fill);border-radius:99px;transition:width .3s ease}
        .ve-ppct{font-family:var(--m);font-size:11px;color:var(--tx2);font-weight:600;min-width:32px;text-align:right}
        .ve-pdf-btn{margin-top:12px;padding:8px 18px;border-radius:var(--r);background:var(--s2);border:1px solid var(--bd2);color:var(--tx2);cursor:pointer;font-family:var(--f);font-size:12px;font-weight:500;transition:all .15s}
        .ve-pdf-btn:hover{border-color:var(--acc);color:var(--tx);background:var(--acc-mute)}

        /* ═══ PDF VIEWER ═══ */
        .pdf-wrap{flex:1;min-height:0}
        .pdf-frame{width:100%;height:100%;border:none;background:var(--s2)}

        /* ═══ IMAGE VIEWER ═══ */
        .img-viewer{flex:1;display:flex;flex-direction:column;min-height:0}
        .img-toolbar{display:flex;align-items:center;gap:12px;padding:8px 16px;border-bottom:1px solid var(--bd);background:var(--s1);flex-shrink:0;flex-wrap:wrap}
        .img-name{font-size:12px;font-weight:500;color:var(--tx);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .img-size{font-size:11px;color:var(--tx3);font-family:var(--m)}
        .img-zoom-controls{display:flex;align-items:center;gap:4px;margin-left:auto}
        .img-zoom-btn{width:28px;height:28px;border-radius:6px;background:var(--s2);border:1px solid var(--bd2);color:var(--tx2);cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;transition:all .12s;font-family:var(--f)}
        .img-zoom-btn:hover{border-color:var(--tx2);color:var(--tx);background:var(--s3)}
        .img-zoom-val{font-family:var(--m);font-size:11px;color:var(--tx2);min-width:36px;text-align:center}
        .img-dl-btn{padding:5px 12px;border-radius:6px;background:var(--s2);border:1px solid var(--bd2);color:var(--tx2);cursor:pointer;font-family:var(--f);font-size:11px;font-weight:500;text-decoration:none;transition:all .12s;flex-shrink:0}
        .img-dl-btn:hover{border-color:var(--acc);color:var(--tx);background:var(--acc-mute)}
        .img-canvas{flex:1;overflow:auto;display:flex;align-items:center;justify-content:center;padding:24px;background:repeating-conic-gradient(var(--checker1) 0% 25%,var(--checker2) 0% 50%) 50%/16px 16px}
        .img-preview{max-height:100%;object-fit:contain;border-radius:4px;transition:width .2s ease;user-select:none}

        /* ═══ FILE INFO VIEWER (Word / PPTX) ═══ */
        .file-info-viewer{flex:1;display:flex;align-items:center;justify-content:center;padding:40px}
        .fi-card{display:flex;flex-direction:column;align-items:center;gap:16px;padding:32px 40px;background:var(--s1);border:1px solid var(--bd);border-radius:12px;max-width:380px;width:100%}
        .fi-icon{font-size:40px;color:var(--tx3)}
        .fi-name{font-size:14px;font-weight:600;color:var(--tx);text-align:center;word-break:break-all}
        .fi-details{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center}
        .fi-badge{font-family:var(--m);font-size:10px;font-weight:600;color:var(--tx2);background:var(--s3);padding:2px 8px;border-radius:4px;letter-spacing:.5px;border:1px solid var(--bd2)}
        .fi-size{font-size:11px;color:var(--tx3);font-family:var(--m)}
        .fi-type{font-size:11px;color:var(--tx3)}
        .fi-status{font-size:12px;padding:6px 14px;border-radius:6px;display:flex;align-items:center;gap:6px}
        .fi-status-ok{color:var(--ok);background:var(--acc-mute)}
        .fi-status-err{color:var(--err);background:var(--acc-mute)}
        .fi-status-active{color:var(--tx2);background:var(--s2)}
        .fi-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:4px}
        .fi-dl-btn,.fi-link-btn{padding:8px 16px;border-radius:var(--r);font-family:var(--f);font-size:12px;font-weight:500;cursor:pointer;text-decoration:none;transition:all .12s;text-align:center}
        .fi-dl-btn{background:var(--inv);color:var(--inv-tx);border:none}
        .fi-dl-btn:hover{opacity:.85}
        .fi-link-btn{background:var(--s2);color:var(--tx2);border:1px solid var(--bd2)}
        .fi-link-btn:hover{border-color:var(--acc);color:var(--tx);background:var(--acc-mute)}

        /* ═══ TEXT VIEWER ═══ */
        .rlayout{flex:1;display:flex;min-height:0}
        .psidebar{width:180px;min-width:180px;border-right:1px solid var(--bd);overflow-y:auto;background:var(--s1)}
        .pg-title{font-size:9px;font-weight:600;color:var(--tx3);text-transform:uppercase;letter-spacing:.8px;padding:12px 12px 8px}
        .plist{display:flex;flex-direction:column;gap:1px;padding:0 6px 6px}
        .pbtn{width:100%;text-align:left;padding:7px 8px;border-radius:6px;border:none;background:transparent;cursor:pointer;display:flex;align-items:center;gap:8px;transition:all .1s;color:var(--tx)}
        .pbtn:hover{background:var(--s2)}
        .pbtn-on{background:var(--s3)!important}
        .pnum{font-family:var(--m);font-size:10px;color:var(--tx2);font-weight:600;min-width:18px;flex-shrink:0}
        .psnip{font-size:10.5px;color:var(--tx3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
        .pbtn-on .psnip{color:var(--tx2)}
        .pviewer{flex:1;display:flex;flex-direction:column;min-width:0}
        .pvtop{display:flex;align-items:center;gap:12px;padding:8px 16px;border-bottom:1px solid var(--bd);background:var(--s1)}
        .pvlabel{font-family:var(--m);font-size:11px;color:var(--tx2)}
        .pvfile{font-size:11px;color:var(--tx3);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right}
        .bcopy{padding:4px 12px;border-radius:6px;background:var(--s3);border:1px solid var(--bd2);color:var(--tx2);cursor:pointer;font-size:11px;transition:all .1s;font-family:var(--f);font-weight:500;flex-shrink:0}
        .bcopy:hover{border-color:var(--acc);color:var(--tx)}
        .ptext{flex:1;overflow-y:auto;padding:20px 24px;font-size:13.5px;line-height:1.85;color:var(--tx2);white-space:pre-wrap;font-family:var(--f);font-weight:400}

        ::-webkit-scrollbar{width:4px;height:4px}
        ::-webkit-scrollbar-track{background:transparent}
        ::-webkit-scrollbar-thumb{background:var(--bd2);border-radius:4px}
        ::-webkit-scrollbar-thumb:hover{background:var(--bd3)}

        @media(max-width:768px){
          .sidebar{position:fixed;z-index:100;height:100vh;box-shadow:2px 0 20px rgba(0,0,0,.3)}
          .mhdr{flex-wrap:wrap}
        }
      `}</style>
    </div>
  );
}