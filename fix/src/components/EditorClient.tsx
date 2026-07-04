"use client";

import { useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { v4 as uuidv4 } from "uuid";
import UploadZone from "./UploadZone";
import VideoPlayer from "./VideoPlayer";
import Timeline from "./Timeline";
import AutoMoments from "./AutoMoments";
import CutsList from "./CutsList";
import { formatFileSize, formatTime } from "@/lib/utils";
import type {
  AuthUser, CutSegment, Moment, VideoInfo,
  ProcessingStatus, BatchExportProgress,
} from "@/lib/types";

interface Props {
  user: AuthUser;
}

export default function EditorClient({ user }: Props) {
  const router = useRouter();

  // UI
  const [showMenu, setShowMenu] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  // Video
  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [isLoadingFile, setIsLoadingFile] = useState(false);

  // Cuts & Moments
  const [cuts, setCuts] = useState<CutSegment[]>([]);
  const [moments, setMoments] = useState<Moment[]>([]);
  const [isAnalyzingMoments, setIsAnalyzingMoments] = useState(false);

  // Export
  const [status, setStatus] = useState<ProcessingStatus>("idle");
  const [progress, setProgress] = useState(0);
  const [exportedUrl, setExportedUrl] = useState<string | null>(null);
  const [exportedName, setExportedName] = useState<string | null>(null);
  const [batch, setBatch] = useState<BatchExportProgress | null>(null);
  const [isBatchExporting, setIsBatchExporting] = useState(false);

  // Tab
  const [tab, setTab] = useState<"auto" | "manual">("auto");

  const fileRef = useRef<File | null>(null);
  const initials = user.name.split(" ").map((w) => w[0]).join("").toUpperCase().slice(0, 2);

  /* ─── Auth ─── */
  const handleLogout = useCallback(async () => {
    setLoggingOut(true);
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }, [router]);

  /* ─── File ─── */
  const handleFileSelect = useCallback((file: File) => {
    setIsLoadingFile(true);
    setExportedUrl(null); setExportedName(null);
    setCuts([]); setMoments([]);
    setStatus("idle"); setProgress(0); setBatch(null);
    const url = URL.createObjectURL(file);
    fileRef.current = file;
    setVideoInfo({ name: file.name, size: file.size, type: file.type, duration: 0, url });
    setIsLoadingFile(false);
  }, []);

  const handleDurationChange = useCallback((dur: number) => {
    setDuration(dur);
    setTrimEnd(dur);
    setVideoInfo((p) => (p ? { ...p, duration: dur } : null));
  }, []);

  /* ─── AI Moments ─── */
  const handleAnalyzeMoments = useCallback(async (count: number) => {
    if (!videoInfo || duration <= 0) return;
    setIsAnalyzingMoments(true);
    try {
      const res = await fetch("/api/ai-analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ duration, fileName: videoInfo.name, fileSize: videoInfo.size, autoMoments: true, momentCount: count }),
      });
      if (res.ok) {
        const d = await res.json();
        setMoments(d.moments.map((m: Moment) => ({ ...m, selected: true, exported: false, exporting: false })));
      }
    } finally { setIsAnalyzingMoments(false); }
  }, [videoInfo, duration]);

  const handleSelectMoment = useCallback((id: string) => {
    const m = moments.find((x) => x.id === id);
    if (m) { setTrimStart(m.start); setTrimEnd(m.end); }
  }, [moments]);
  const handleToggleSelect = useCallback((id: string) => setMoments((p) => p.map((m) => m.id === id ? { ...m, selected: !m.selected } : m)), []);
  const handleSelectAll = useCallback(() => setMoments((p) => p.map((m) => ({ ...m, selected: true }))), []);
  const handleDeselectAll = useCallback(() => setMoments((p) => p.map((m) => ({ ...m, selected: false }))), []);

  /* ─── Manual Cuts ─── */
  const handleAddCut = useCallback(() => {
    setCuts((p) => [...p, { id: uuidv4(), start: trimStart, end: trimEnd, label: `Potongan ${p.length + 1}` }]);
  }, [trimStart, trimEnd]);
  const handleRemoveCut = useCallback((id: string) => setCuts((p) => p.filter((c) => c.id !== id)), []);

  /* ─── Export single segment ─── */
  const doExport = useCallback(
    (start: number, end: number, fileName: string): Promise<{ url: string; name: string } | null> => {
      if (!videoInfo) return Promise.resolve(null);
      return new Promise((resolve) => {
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;

        video.onloadeddata = async () => {
          const canvas = document.createElement("canvas");
          canvas.width = video.videoWidth || 1280;
          canvas.height = video.videoHeight || 720;
          const ctx = canvas.getContext("2d")!;
          const stream = canvas.captureStream(30);
          const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" : "video/webm";
          const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_000_000 });
          const chunks: Blob[] = [];
          rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
          const done = new Promise<Blob>((r) => { rec.onstop = () => r(new Blob(chunks, { type: mime })); });

          video.currentTime = start;
          await new Promise<void>((r) => { video.onseeked = () => r(); });

          rec.start(100);
          video.play();

          const total = end - start;
          const draw = () => {
            if (video.currentTime >= end || video.paused || video.ended) {
              video.pause();
              setTimeout(() => rec.stop(), 150);
              return;
            }
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            setProgress(Math.min(100, ((video.currentTime - start) / total) * 100));
            requestAnimationFrame(draw);
          };
          requestAnimationFrame(draw);

          const blob = await done;
          const url = URL.createObjectURL(blob);
          setProgress(100);
          resolve({ url, name: fileName });
        };

        video.onerror = () => resolve(null);
        video.src = videoInfo.url;
        video.load();
      });
    },
    [videoInfo]
  );

  const handleExport = useCallback(async () => {
    if (!videoInfo) return;
    setStatus("exporting"); setProgress(0);
    const base = videoInfo.name.replace(/\.[^/.]+$/, "");
    const result = await doExport(trimStart, trimEnd, `${base}_trimmed.webm`);
    if (result) { setExportedUrl(result.url); setExportedName(result.name); setStatus("done"); }
    else setStatus("error");
  }, [videoInfo, trimStart, trimEnd, doExport]);

  const handleBatchExport = useCallback(async () => {
    const sel = moments.filter((m) => m.selected && !m.exported);
    if (!sel.length || !videoInfo) return;
    setIsBatchExporting(true); setStatus("batch-exporting");
    setBatch({ total: sel.length, completed: 0, current: 0, currentMomentId: null, exportedFiles: [] });
    const base = videoInfo.name.replace(/\.[^/.]+$/, "");

    for (let i = 0; i < sel.length; i++) {
      const m = sel[i];
      setMoments((p) => p.map((x) => x.id === m.id ? { ...x, exporting: true } : x));
      setBatch((p) => p ? { ...p, current: i + 1, currentMomentId: m.id } : null);
      const result = await doExport(m.start, m.end, `${base}_moment${String(i + 1).padStart(2, "0")}.webm`);
      if (result) {
        setMoments((p) => p.map((x) => x.id === m.id ? { ...x, exporting: false, exported: true } : x));
        setBatch((p) => p ? { ...p, completed: i + 1, exportedFiles: [...p.exportedFiles, { name: result.name, url: result.url, momentId: m.id }] } : null);
      } else {
        setMoments((p) => p.map((x) => x.id === m.id ? { ...x, exporting: false } : x));
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    setIsBatchExporting(false); setStatus("done");
  }, [moments, videoInfo, doExport]);

  /* ─── New video ─── */
  const handleNewVideo = useCallback(() => {
    if (videoInfo?.url) URL.revokeObjectURL(videoInfo.url);
    if (exportedUrl) URL.revokeObjectURL(exportedUrl);
    if (batch) batch.exportedFiles.forEach((f) => URL.revokeObjectURL(f.url));
    setVideoInfo(null); setDuration(0); setCurrentTime(0);
    setTrimStart(0); setTrimEnd(0);
    setCuts([]); setMoments([]);
    setStatus("idle"); setProgress(0);
    setExportedUrl(null); setExportedName(null); setBatch(null);
    fileRef.current = null;
  }, [videoInfo, exportedUrl, batch]);

  /* ─── Render ─── */
  const isExporting = status === "exporting" || status === "batch-exporting";

  return (
    <div className="min-h-screen bg-[#0a0a0f]">
      {/* ── Header ── */}
      <header className="sticky top-0 z-50 border-b border-white/5 bg-[#0a0a0f]/90 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between">
          {/* Left */}
          <div className="flex items-center gap-3">
            <Link href="/editor" className="flex items-center gap-2 group">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-md shadow-indigo-500/25">
                <span className="text-sm">✂️</span>
              </div>
              <span className="font-display text-base font-bold bg-gradient-to-r from-indigo-400 to-violet-400 bg-clip-text text-transparent">
                CutAI
              </span>
            </Link>

            <Link
              href="/"
              className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 text-xs text-gray-500 hover:text-white bg-white/5 hover:bg-white/10 border border-white/5 rounded-lg transition-all"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" /></svg>
              Beranda
            </Link>
          </div>

          {/* Right */}
          <div className="relative">
            <button onClick={() => setShowMenu(!showMenu)} className="flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-white/5 transition-colors">
              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-xs font-bold text-white">
                {initials}
              </div>
              <span className="hidden sm:block text-sm text-gray-200">{user.name}</span>
              <svg className={`w-3 h-3 text-gray-500 transition-transform ${showMenu ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
            </button>
            {showMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowMenu(false)} />
                <div className="absolute right-0 top-full mt-2 w-48 rounded-xl border border-white/10 bg-[#12121a] shadow-2xl z-50 overflow-hidden">
                  <div className="p-3 border-b border-white/5">
                    <p className="text-sm font-medium">{user.name}</p>
                    <p className="text-xs text-gray-500 truncate">{user.email}</p>
                  </div>
                  <div className="p-1">
                    <button
                      onClick={handleLogout}
                      disabled={loggingOut}
                      className="flex items-center gap-2 w-full px-3 py-2 text-sm text-red-400 hover:bg-red-500/10 rounded-lg transition-colors"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
                      {loggingOut ? "Keluar..." : "Keluar"}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* ── Main ── */}
      <main className="max-w-7xl mx-auto px-4 py-6">
        {!videoInfo ? (
          /* ── Upload screen ── */
          <div className="max-w-2xl mx-auto">
            <div className="text-center py-8 mb-4">
              <div className="w-16 h-16 mx-auto mb-4 bg-gradient-to-br from-indigo-500/20 to-violet-500/20 rounded-2xl flex items-center justify-center border border-indigo-500/20">
                <span className="text-3xl">🎬</span>
              </div>
              <h1 className="font-display text-3xl font-bold mb-2">
                Halo, {user.name.split(" ")[0]}!
              </h1>
              <p className="text-gray-400">
                Upload video untuk mulai memotong secara otomatis.
              </p>
            </div>

            <UploadZone onFileSelect={handleFileSelect} isLoading={isLoadingFile} />

            <div className="grid grid-cols-3 gap-3 mt-6">
              {[
                { icon: "⚡", text: "Auto 10-15 Klip" },
                { icon: "🔒", text: "100% Offline" },
                { icon: "📦", text: "Batch Export" },
              ].map((f, i) => (
                <div key={i} className="p-3 rounded-xl border border-white/5 bg-white/[0.02] text-center">
                  <div className="text-xl mb-1">{f.icon}</div>
                  <p className="text-[11px] text-gray-400">{f.text}</p>
                </div>
              ))}
            </div>
          </div>
        ) : (
          /* ── Editor ── */
          <div>
            {/* Video info bar */}
            <div className="flex items-center justify-between mb-4 p-3 rounded-xl bg-white/[0.02] border border-white/5">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg bg-indigo-500/10 flex items-center justify-center flex-shrink-0">
                  <svg className="w-5 h-5 text-indigo-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                </div>
                <div className="min-w-0">
                  <p className="font-medium text-sm truncate">{videoInfo.name}</p>
                  <p className="text-xs text-gray-500">{formatFileSize(videoInfo.size)} · {duration > 0 ? formatTime(duration).split(".")[0] : "Memuat..."}</p>
                </div>
              </div>
              <button onClick={handleNewVideo} className="px-3 py-1.5 text-xs font-medium bg-white/5 hover:bg-white/10 text-gray-300 border border-white/10 rounded-lg transition-colors">
                Ganti Video
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {/* Left */}
              <div className="lg:col-span-2 space-y-4">
                <VideoPlayer
                  videoUrl={videoInfo.url} currentTime={currentTime}
                  onTimeUpdate={setCurrentTime} onDurationChange={handleDurationChange}
                  trimStart={trimStart} trimEnd={trimEnd} duration={duration}
                />
                {duration > 0 && (
                  <Timeline
                    duration={duration} trimStart={trimStart} trimEnd={trimEnd}
                    onTrimStartChange={setTrimStart} onTrimEndChange={setTrimEnd}
                    currentTime={currentTime} cuts={cuts}
                  />
                )}
                {duration > 0 && (
                  <div className="flex gap-1 bg-white/[0.02] p-1 rounded-xl border border-white/5">
                    <button onClick={() => setTab("auto")} className={`flex-1 py-2 px-4 text-sm font-medium rounded-lg transition-all ${tab === "auto" ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"}`}>
                      ⚡ Auto Moments
                    </button>
                    <button onClick={() => setTab("manual")} className={`flex-1 py-2 px-4 text-sm font-medium rounded-lg transition-all ${tab === "manual" ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white" : "text-gray-400 hover:text-white hover:bg-white/5"}`}>
                      ✂️ Manual Cut
                    </button>
                  </div>
                )}
                {duration > 0 && tab === "manual" && (
                  <CutsList cuts={cuts} onRemoveCut={handleRemoveCut} onAddCut={handleAddCut} trimStart={trimStart} trimEnd={trimEnd} />
                )}
              </div>

              {/* Right */}
              <div className="space-y-4">
                {duration > 0 && tab === "auto" && (
                  <AutoMoments
                    moments={moments} isAnalyzing={isAnalyzingMoments}
                    onAnalyze={handleAnalyzeMoments} onSelectMoment={handleSelectMoment}
                    onToggleSelect={handleToggleSelect} onSelectAll={handleSelectAll}
                    onDeselectAll={handleDeselectAll} onBatchExport={handleBatchExport}
                    batchProgress={batch} isExporting={isBatchExporting}
                  />
                )}

                {/* Export Panel */}
                {duration > 0 && (
                  <div className="rounded-xl border border-white/5 bg-white/[0.02] p-4">
                    <h3 className="text-sm font-semibold flex items-center gap-2 mb-4">
                      <span className="w-6 h-6 rounded-lg bg-amber-500/15 flex items-center justify-center text-amber-300 text-xs">📦</span>
                      Ekspor Satu Klip
                    </h3>

                    <div className="grid grid-cols-3 gap-2 text-xs mb-4">
                      <div className="bg-white/[0.03] rounded-lg p-2.5 text-center">
                        <p className="text-gray-500 mb-0.5">Mulai</p>
                        <p className="font-mono text-green-400">{formatTime(trimStart).split(".")[0]}</p>
                      </div>
                      <div className="bg-white/[0.03] rounded-lg p-2.5 text-center">
                        <p className="text-gray-500 mb-0.5">Akhir</p>
                        <p className="font-mono text-red-400">{formatTime(trimEnd).split(".")[0]}</p>
                      </div>
                      <div className="bg-white/[0.03] rounded-lg p-2.5 text-center">
                        <p className="text-gray-500 mb-0.5">Durasi</p>
                        <p className="font-mono text-indigo-400">{formatTime(trimEnd - trimStart).split(".")[0]}</p>
                      </div>
                    </div>

                    {status === "exporting" && (
                      <div className="mb-3">
                        <div className="flex justify-between text-[11px] text-gray-400 mb-1">
                          <span>Mengekspor...</span>
                          <span>{Math.round(progress)}%</span>
                        </div>
                        <div className="h-1.5 bg-white/5 rounded-full overflow-hidden">
                          <div className="h-full bg-gradient-to-r from-indigo-500 to-violet-500 rounded-full transition-all" style={{ width: `${progress}%` }} />
                        </div>
                      </div>
                    )}

                    <button
                      onClick={handleExport}
                      disabled={isExporting}
                      className="w-full py-3 rounded-xl text-sm font-semibold bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white shadow-lg shadow-indigo-600/20 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                    >
                      {status === "exporting" ? "⏳ Memproses..." : "✂️ Potong & Ekspor"}
                    </button>

                    <p className="text-[10px] text-gray-600 text-center mt-2">
                      100% offline — diproses di browser Anda
                    </p>

                    {exportedUrl && status === "done" && (
                      <div className="mt-3 p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 bg-emerald-500/20 rounded-full flex items-center justify-center flex-shrink-0 text-emerald-400">✓</div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-emerald-300 font-medium">Berhasil!</p>
                            <p className="text-[11px] text-gray-500 truncate">{exportedName}</p>
                          </div>
                          <a href={exportedUrl} download={exportedName || "video.webm"} className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium rounded-lg transition-colors flex-shrink-0">
                            ⬇️ Download
                          </a>
                        </div>
                      </div>
                    )}

                    {status === "error" && (
                      <div className="mt-3 p-3 bg-red-500/10 border border-red-500/20 rounded-xl text-center">
                        <p className="text-sm text-red-400">Gagal mengekspor. Coba lagi.</p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
