import { useState, useEffect, useRef, useCallback } from 'react'
import AgoraRTC from 'agora-rtc-sdk-ng'
import {
  AgoraRTCProvider,
  useRTCClient,
  useJoin,
  useRemoteUsers,
  useRemoteVideoTracks,
  RemoteVideoTrack,
} from 'agora-rtc-react'
import './App.css'

const APP_ID = '89bfa55ce22e4cd8af5451c23a45769d'
const CAMERAS = Array.from({ length: 6 }, (_, i) => `gmsl_cam${i}`)
const STATS_INTERVAL_MS = 500
const HISTORY_SIZE = 120 // 60 seconds at 500ms intervals

function createClient() {
  return AgoraRTC.createClient({ mode: 'live', codec: 'h264' })
}

// Global render stats store — StreamCards write, CSV logger reads
const renderStatsStore = new Map()

// Global latency log buffer with multi-format export
const latencyLog = {
  rows: [],
  startTime: null,
  add(row) {
    if (!this.startTime) this.startTime = Date.now()
    this.rows.push(row)
  },
  _save(blob, filename) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  },
  _timestamp() {
    return new Date().toISOString().slice(0, 19).replace(/:/g, '-')
  },
  downloadCSV() {
    const header = 'timestamp_ms,elapsed_s,uid,end2end_ms,network_transport_ms,decode_jitter_ms,rtt_ms,fps,paint_fps,dropped_frames,bitrate_kbps,packet_loss,resolution,codec\n'
    const body = this.rows.map(r =>
      `${r.ts},${r.elapsed},${r.uid},${r.e2e},${r.transport},${r.jitter},${r.rtt},${r.fps},${r.paintFps ?? ''},${r.droppedFrames ?? ''},${r.bitrate},${r.packetLoss},${r.resolution},${r.codec}`
    ).join('\n')
    this._save(
      new Blob([header + body], { type: 'text/csv' }),
      `latency_${this._timestamp()}.csv`
    )
  },
  downloadJSON() {
    const data = {
      exportedAt: new Date().toISOString(),
      durationSec: this.startTime ? ((Date.now() - this.startTime) / 1000).toFixed(1) : 0,
      sampleCount: this.rows.length,
      samples: this.rows.map(r => ({
        timestamp_ms: r.ts,
        elapsed_s: parseFloat(r.elapsed),
        uid: r.uid,
        latency: {
          end2end_ms: r.e2e,
          network_transport_ms: r.transport,
          decode_jitter_ms: r.jitter,
          rtt_ms: r.rtt,
        },
        video: {
          fps: r.fps,
          paint_fps: r.paintFps ?? null,
          dropped_frames: r.droppedFrames ?? null,
          bitrate_kbps: r.bitrate,
          packet_loss: r.packetLoss,
          resolution: r.resolution,
          codec: r.codec,
        },
      })),
    }
    this._save(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
      `latency_${this._timestamp()}.json`
    )
  },
  clear() {
    this.rows = []
    this.startTime = null
  }
}

function useVideoStats() {
  const client = useRTCClient()
  const [stats, setStats] = useState({})

  useEffect(() => {
    const id = setInterval(() => {
      try {
        const videoStats = client.getRemoteVideoStats()
        setStats(videoStats)
      } catch {
        // client not ready yet
      }
    }, STATS_INTERVAL_MS)
    return () => clearInterval(id)
  }, [client])

  return stats
}

function useNetworkStats() {
  const client = useRTCClient()
  const [rtt, setRtt] = useState(null)

  useEffect(() => {
    const id = setInterval(() => {
      try {
        const transport = client.getRTCStats()
        setRtt(transport.RTT ?? null)
      } catch {
        // not ready
      }
    }, STATS_INTERVAL_MS)
    return () => clearInterval(id)
  }, [client])

  return rtt
}

function useLatencyLogger(stats, rtt) {
  useEffect(() => {
    const now = Date.now()
    const elapsed = latencyLog.startTime ? ((now - latencyLog.startTime) / 1000).toFixed(1) : '0.0'
    for (const [uid, s] of Object.entries(stats)) {
      if (s.end2EndDelay == null) continue
      const rs = renderStatsStore.get(uid)
      latencyLog.add({
        ts: now,
        elapsed,
        uid,
        e2e: Math.round(s.end2EndDelay ?? 0),
        transport: Math.round(s.transportDelay ?? 0),
        jitter: Math.round(s.receiveDelay ?? 0),
        rtt: Math.round(rtt ?? 0),
        fps: Math.round(s.receiveFrameRate ?? 0),
        paintFps: rs?.paintFps ?? null,
        droppedFrames: rs?.droppedFrames ?? null,
        bitrate: Math.round((s.receiveBitrate ?? 0) / 1000),
        packetLoss: Math.round(s.receivePacketsLost ?? 0),
        resolution: `${s.receiveResolutionWidth}x${s.receiveResolutionHeight}`,
        codec: s.codecType ?? '',
      })
    }
  }, [stats, rtt])
}

function useLatencyHistory(uid, stats) {
  const historyRef = useRef({})

  useEffect(() => {
    const s = stats[uid]
    if (!s || s.end2EndDelay == null) return

    if (!historyRef.current[uid]) {
      historyRef.current[uid] = { e2e: [], transport: [], jitter: [], samples: 0 }
    }
    const h = historyRef.current[uid]
    h.e2e.push(s.end2EndDelay)
    h.transport.push(s.transportDelay)
    h.jitter.push(s.receiveDelay)
    h.samples++

    if (h.e2e.length > HISTORY_SIZE) {
      h.e2e.shift()
      h.transport.shift()
      h.jitter.shift()
    }
  }, [uid, stats])

  return historyRef.current[uid] ?? null
}

function calcStats(arr) {
  if (!arr || arr.length === 0) return { min: 0, max: 0, avg: 0, p95: 0 }
  const sorted = [...arr].sort((a, b) => a - b)
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  const avg = Math.round(arr.reduce((a, b) => a + b, 0) / arr.length)
  const p95 = sorted[Math.floor(sorted.length * 0.95)]
  return { min, max, avg, p95 }
}

function fmt(val) {
  if (val == null) return '—'
  return Math.round(val)
}

function latencyColor(ms) {
  if (ms == null) return '#fff'
  if (ms < 200) return '#4ade80'  // green
  if (ms < 400) return '#facc15'  // yellow
  return '#f87171'                 // red
}

// Measures actual browser frame paint timing via requestVideoFrameCallback.
// Returns { avgInterval, droppedFrames, paintFps } or null if not supported.
function useRenderLatency(containerRef) {
  const [renderStats, setRenderStats] = useState(null)
  const stateRef = useRef({ intervals: [], lastPaintTime: null, totalFrames: 0, active: false, attachedVideo: null })

  useEffect(() => {
    const state = stateRef.current
    state.active = true

    const container = containerRef.current
    if (!container) return

    function attachToVideo(video) {
      if (state.attachedVideo === video) return  // already attached
      state.attachedVideo = video
      state.intervals = []
      state.lastPaintTime = null
      state.totalFrames = 0

      console.log('[RenderLatency] attached to <video> element', video)

      if (video.requestVideoFrameCallback) {
        function onFrame(_now, metadata) {
          if (!state.active || state.attachedVideo !== video) return

          if (state.lastPaintTime !== null) {
            const interval = metadata.presentationTime - state.lastPaintTime
            if (interval > 0 && interval < 1000) {  // sanity check
              state.intervals.push(interval)
              if (state.intervals.length > 60) state.intervals.shift()
            }
          }
          state.lastPaintTime = metadata.presentationTime
          state.totalFrames++

          const quality = video.getVideoPlaybackQuality?.()
          const dropped = quality?.droppedVideoFrames ?? 0

          // Update React state every 15 frames
          if (state.totalFrames % 15 === 0 && state.intervals.length > 0) {
            const avgInterval = state.intervals.reduce((a, b) => a + b, 0) / state.intervals.length
            setRenderStats({
              avgInterval: Math.round(avgInterval * 10) / 10,
              paintFps: avgInterval > 0 ? Math.round(1000 / avgInterval) : null,
              droppedFrames: dropped,
              supported: true,
            })
          }

          video.requestVideoFrameCallback(onFrame)
        }
        video.requestVideoFrameCallback(onFrame)
      } else {
        // Fallback: poll VideoPlaybackQuality
        const id = setInterval(() => {
          if (!state.active) { clearInterval(id); return }
          const quality = video.getVideoPlaybackQuality?.()
          if (quality) {
            setRenderStats({
              avgInterval: null,
              paintFps: quality.totalVideoFrames > 0
                ? Math.round(quality.totalVideoFrames / (performance.now() / 1000))
                : null,
              droppedFrames: quality.droppedVideoFrames ?? null,
              supported: false,
            })
          }
        }, 1000)
      }
    }

    // Poll for the <video> element — the Agora SDK creates it asynchronously
    // and may recreate it when tracks change. Polling is more reliable than
    // MutationObserver for deeply nested or replaced elements.
    const pollId = setInterval(() => {
      if (!state.active) return
      const video = container.querySelector('video')
      if (video && video !== state.attachedVideo) {
        attachToVideo(video)
      }
    }, 500)

    // Also check immediately
    const video = container.querySelector('video')
    if (video) attachToVideo(video)

    return () => {
      state.active = false
      state.attachedVideo = null
      clearInterval(pollId)
    }
  }, [containerRef])

  return renderStats
}

function StatsOverlay({ uid, stats, rtt, renderStats }) {
  const s = stats[uid]
  const history = useLatencyHistory(uid, stats)
  const [showDetail, setShowDetail] = useState(false)

  if (!s) return null

  const e2eStats = history ? calcStats(history.e2e) : null
  const transportStats = history ? calcStats(history.transport) : null
  const jitterStats = history ? calcStats(history.jitter) : null

  return (
    <div className="stats-overlay" onClick={() => setShowDetail(v => !v)} style={{ pointerEvents: 'auto', cursor: 'pointer' }}>
      <div className="stats-title">Latency Breakdown {history ? `(${history.samples} samples)` : ''}</div>

      {/* === 1. Pipeline latency (measured on Jetson, shown for reference) === */}
      <div className="stats-section-label">1. Pipeline (capture → Agora SDK)</div>
      <div className="stats-row">
        <span>Sender pipeline</span>
        <span className="stats-val" style={{ color: '#94a3b8' }}>see Jetson logs</span>
      </div>

      {/* === 2. Network latency === */}
      <div className="stats-section-label">2. Network (Jetson → Browser)</div>
      <div className="stats-row">
        <span>Transport delay</span>
        <span className="stats-val" style={{ color: latencyColor(s.transportDelay) }}>{fmt(s.transportDelay)} ms</span>
      </div>
      {rtt != null && (
        <div className="stats-row">
          <span>RTT (round-trip)</span>
          <span className="stats-val">{fmt(rtt)} ms</span>
        </div>
      )}

      {/* === 3. Render latency === */}
      <div className="stats-section-label">3. Render (receive → display)</div>
      <div className="stats-row">
        <span>Decode + jitter buffer</span>
        <span className="stats-val" style={{ color: latencyColor(s.receiveDelay) }}>{fmt(s.receiveDelay)} ms</span>
      </div>
      {renderStats && renderStats.paintFps != null && (
        <div className="stats-row">
          <span>Paint FPS (actual)</span>
          <span className="stats-val">{renderStats.paintFps} fps</span>
        </div>
      )}
      {renderStats && renderStats.droppedFrames != null && renderStats.droppedFrames > 0 && (
        <div className="stats-row">
          <span>Dropped frames</span>
          <span className="stats-val" style={{ color: '#f87171' }}>{renderStats.droppedFrames}</span>
        </div>
      )}

      <hr className="stats-divider" />
      {/* === Total === */}
      <div className="stats-row">
        <span><strong>Total E2E</strong></span>
        <span className="stats-val" style={{ color: latencyColor(s.end2EndDelay) }}><strong>{fmt(s.end2EndDelay)} ms</strong></span>
      </div>
      <div className="stats-row" style={{ opacity: 0.7, fontSize: '0.85em' }}>
        <span>(+ pipeline latency on Jetson)</span>
      </div>

      {showDetail && e2eStats && (
        <>
          <hr className="stats-divider" />
          <div className="stats-title" style={{ color: '#fda' }}>Latency History</div>
          <table className="stats-table">
            <thead>
              <tr><th></th><th>Min</th><th>Avg</th><th>P95</th><th>Max</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>E2E</td>
                <td>{e2eStats.min}</td>
                <td>{e2eStats.avg}</td>
                <td>{e2eStats.p95}</td>
                <td>{e2eStats.max}</td>
              </tr>
              <tr>
                <td>Network</td>
                <td>{transportStats.min}</td>
                <td>{transportStats.avg}</td>
                <td>{transportStats.p95}</td>
                <td>{transportStats.max}</td>
              </tr>
              <tr>
                <td>Decode+Buf</td>
                <td>{jitterStats.min}</td>
                <td>{jitterStats.avg}</td>
                <td>{jitterStats.p95}</td>
                <td>{jitterStats.max}</td>
              </tr>
            </tbody>
          </table>
        </>
      )}

      <hr className="stats-divider" />
      <div className="stats-row">
        <span>Resolution</span>
        <span className="stats-val">{s.receiveResolutionWidth}x{s.receiveResolutionHeight}</span>
      </div>
      <div className="stats-row">
        <span>Frame rate</span>
        <span className="stats-val">{fmt(s.receiveFrameRate)} fps</span>
      </div>
      <div className="stats-row">
        <span>Bitrate</span>
        <span className="stats-val">{s.receiveBitrate ? `${fmt(s.receiveBitrate)} kbps` : '—'}</span>
      </div>
      <div className="stats-row">
        <span>Packet loss</span>
        <span className="stats-val">{fmt(s.receivePacketsLost)}</span>
      </div>
      <div className="stats-row">
        <span>Codec</span>
        <span className="stats-val">{s.codecType ?? '—'}</span>
      </div>
      {!showDetail && <div className="stats-hint">Click for detailed stats</div>}
    </div>
  )
}

function useTeleop(client, isConnected) {
  const [teleopEnabled, setTeleopEnabled] = useState(false)
  const [lastCmd, setLastCmd] = useState(null)
  const [robotStatus, setRobotStatus] = useState(null)

  // Enable teleop once connected (Web SDK doesn't need createDataStream)
  useEffect(() => {
    if (!isConnected) return
    setTeleopEnabled(true)
    console.log('Teleop enabled — sendStreamMessage ready')
    return () => setTeleopEnabled(false)
  }, [isConnected])

  // Listen for data from robot (e.g. battery status, acknowledgments)
  useEffect(() => {
    if (!isConnected) return

    const onStreamMessage = (_uid, data) => {
      try {
        const msg = JSON.parse(new TextDecoder().decode(data))
        setRobotStatus(msg)
      } catch {
        // non-JSON data
      }
    }
    client.on('stream-message', onStreamMessage)
    return () => client.off('stream-message', onStreamMessage)
  }, [client, isConnected])

  const sendTeleop = useCallback((cmd) => {
    if (!teleopEnabled) return
    const msg = { ...cmd, ts: Date.now() }
    const payload = JSON.stringify(msg)
    client.sendStreamMessage(new TextEncoder().encode(payload))
      .then(() => setLastCmd(msg))
      .catch(err => console.error('Failed to send teleop:', err))
  }, [client, teleopEnabled])

  // Keyboard controls
  useEffect(() => {
    if (!teleopEnabled) return

    const keyMap = {
      'ArrowUp':    { linear: 0.5,  angular: 0.0 },
      'ArrowDown':  { linear: -0.5, angular: 0.0 },
      'ArrowLeft':  { linear: 0.0,  angular: 0.5 },
      'ArrowRight': { linear: 0.0,  angular: -0.5 },
      'w':          { linear: 0.5,  angular: 0.0 },
      's':          { linear: -0.5, angular: 0.0 },
      'a':          { linear: 0.0,  angular: 0.5 },
      'd':          { linear: 0.0,  angular: -0.5 },
      ' ':          { linear: 0.0,  angular: 0.0 },  // space = stop
    }

    const onKeyDown = (e) => {
      const cmd = keyMap[e.key]
      if (cmd) {
        e.preventDefault()
        sendTeleop(cmd)
      }
    }

    const onKeyUp = (e) => {
      if (keyMap[e.key]) {
        e.preventDefault()
        sendTeleop({ linear: 0.0, angular: 0.0 })
      }
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [teleopEnabled, sendTeleop])

  return { teleopEnabled, lastCmd, robotStatus, sendTeleop }
}

function TeleopPanel({ teleopEnabled, lastCmd, robotStatus, sendTeleop }) {
  if (!teleopEnabled) {
    return <div className="teleop-panel teleop-disabled">Teleop: connecting data stream...</div>
  }

  return (
    <div className="teleop-panel">
      <div className="teleop-title">Teleop Controls</div>
      <div className="teleop-buttons">
        <div className="teleop-row">
          <button className="teleop-btn" onMouseDown={() => sendTeleop({ linear: 0.5, angular: 0.0 })} onMouseUp={() => sendTeleop({ linear: 0, angular: 0 })}>W</button>
        </div>
        <div className="teleop-row">
          <button className="teleop-btn" onMouseDown={() => sendTeleop({ linear: 0, angular: 0.5 })} onMouseUp={() => sendTeleop({ linear: 0, angular: 0 })}>A</button>
          <button className="teleop-btn stop-btn" onClick={() => sendTeleop({ linear: 0, angular: 0 })}>STOP</button>
          <button className="teleop-btn" onMouseDown={() => sendTeleop({ linear: 0, angular: -0.5 })} onMouseUp={() => sendTeleop({ linear: 0, angular: 0 })}>D</button>
        </div>
        <div className="teleop-row">
          <button className="teleop-btn" onMouseDown={() => sendTeleop({ linear: -0.5, angular: 0.0 })} onMouseUp={() => sendTeleop({ linear: 0, angular: 0 })}>S</button>
        </div>
      </div>
      <div className="teleop-hint">Keyboard: W/A/S/D or Arrow keys | Space = Stop</div>
      {lastCmd && (
        <div className="teleop-status">
          Last: linear={lastCmd.linear} angular={lastCmd.angular} ts={lastCmd.ts}
        </div>
      )}
      {robotStatus && (
        <div className="teleop-status robot-status">
          Robot: {JSON.stringify(robotStatus)}
        </div>
      )}
    </div>
  )
}

function StreamCard({ track, showStats, videoStats, rtt }) {
  const containerRef = useRef(null)
  const renderStats = useRenderLatency(containerRef)
  const uid = track.getUserId()

  // Publish render stats globally so CSV logger can pick them up
  useEffect(() => {
    if (renderStats) renderStatsStore.set(uid, renderStats)
    return () => renderStatsStore.delete(uid)
  }, [uid, renderStats])

  return (
    <div className="stream-card" ref={containerRef}>
      <RemoteVideoTrack track={track} play={true} style={{ width: '100%', height: '100%' }} />
      <div className="stream-label">UID: {uid}</div>
      {showStats && <StatsOverlay uid={uid} stats={videoStats} rtt={rtt} renderStats={renderStats} />}
    </div>
  )
}

function ViewerInner({ channel }) {
  const client = useRTCClient()
  const { isConnected, error: joinError } = useJoin({
    appid: APP_ID,
    channel,
    token: null,
  })

  const remoteUsers = useRemoteUsers()
  const { videoTracks } = useRemoteVideoTracks(remoteUsers)
  const videoStats = useVideoStats()
  const rtt = useNetworkStats()
  const [showStats, setShowStats] = useState(true)
  const { teleopEnabled, lastCmd, robotStatus, sendTeleop } = useTeleop(client, isConnected)
  useLatencyLogger(videoStats, rtt)

  if (joinError) {
    return <div className="camera-panel"><div className="camera-header">{channel}</div><div className="status error">Failed to join: {joinError.message}</div></div>
  }

  if (!isConnected) {
    return <div className="camera-panel"><div className="camera-header">{channel}</div><div className="status">Connecting...</div></div>
  }

  return (
    <div className="camera-panel">
      <div className="camera-header">
        {channel} — {remoteUsers.length} stream(s)
        <button className="toggle-stats" onClick={() => setShowStats((v) => !v)}>
          {showStats ? 'Hide Stats' : 'Stats'}
        </button>
      </div>
      {remoteUsers.length === 0 ? (
        <div className="status waiting">Waiting for stream...</div>
      ) : (
        <div className="camera-streams">
          {videoTracks.map((track) => (
            <StreamCard key={track.getUserId()} track={track} showStats={showStats} videoStats={videoStats} rtt={rtt} />
          ))}
        </div>
      )}
    </div>
  )
}

function Viewer({ channel }) {
  const [client] = useState(() => createClient())
  return (
    <AgoraRTCProvider client={client}>
      <ViewerInner channel={channel} />
    </AgoraRTCProvider>
  )
}

function ExportToolbar() {
  const [rowCount, setRowCount] = useState(latencyLog.rows.length)

  // Refresh row count periodically so the badge stays current
  useEffect(() => {
    const id = setInterval(() => setRowCount(latencyLog.rows.length), 1000)
    return () => clearInterval(id)
  }, [])

  return (
    <div className="export-toolbar">
      <span className="export-badge">{rowCount} samples</span>
      <button className="export-btn" onClick={() => latencyLog.downloadJSON()} title="Structured JSON — best for programmatic analysis">
        JSON
      </button>
      <button className="export-btn" onClick={() => latencyLog.downloadCSV()} title="CSV — good for spreadsheets">
        CSV
      </button>
      <button
        className="export-btn export-btn-danger"
        onClick={() => {
          if (rowCount === 0 || window.confirm(`Clear ${rowCount} latency samples?`)) {
            latencyLog.clear()
            setRowCount(0)
          }
        }}
        title="Discard all collected samples"
      >
        Clear
      </button>
    </div>
  )
}

function App() {
  const [selected, setSelected] = useState(new Set())
  const [activeChannels, setActiveChannels] = useState(null)

  const toggle = (cam) => {
    setSelected(prev => {
      const next = new Set(prev)
      next.has(cam) ? next.delete(cam) : next.add(cam)
      return next
    })
  }

  const selectAll = () => setSelected(new Set(CAMERAS))
  const selectNone = () => setSelected(new Set())

  const handleJoin = () => {
    if (selected.size > 0) setActiveChannels([...selected].sort())
  }

  const handleLeave = () => setActiveChannels(null)

  return (
    <div className="app">
      <h1>Agora Stream Viewer</h1>

      {!activeChannels ? (
        <div className="camera-selector">
          <label className="selector-label">Select Cameras</label>
          <div className="selector-actions">
            <button type="button" className="selector-btn" onClick={selectAll}>All</button>
            <button type="button" className="selector-btn" onClick={selectNone}>None</button>
          </div>
          <div className="camera-checkboxes">
            {CAMERAS.map(cam => (
              <label key={cam} className={`camera-checkbox ${selected.has(cam) ? 'checked' : ''}`}>
                <input
                  type="checkbox"
                  checked={selected.has(cam)}
                  onChange={() => toggle(cam)}
                />
                {cam}
              </label>
            ))}
          </div>
          <button
            className="join-btn"
            onClick={handleJoin}
            disabled={selected.size === 0}
          >
            Join {selected.size} Camera{selected.size !== 1 ? 's' : ''}
          </button>
          <ExportToolbar />
        </div>
      ) : (
        <div>
          <div className="active-toolbar">
            <button className="leave-btn" onClick={handleLeave}>
              Leave All
            </button>
            <ExportToolbar />
          </div>
          <div className="cameras-grid">
            {activeChannels.map(ch => (
              <Viewer key={ch} channel={ch} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export default App
