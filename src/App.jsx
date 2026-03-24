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
const DEFAULT_CHANNEL = 'gmsl_cam'
const STATS_INTERVAL_MS = 500
const HISTORY_SIZE = 120 // 60 seconds at 500ms intervals

const client = AgoraRTC.createClient({ mode: 'live', codec: 'h264' })

// Global CSV log buffer for download
const csvLog = {
  rows: [],
  startTime: null,
  add(row) {
    if (!this.startTime) this.startTime = Date.now()
    this.rows.push(row)
  },
  download() {
    const header = 'timestamp_ms,elapsed_s,uid,end2end_ms,transport_ms,jitter_buffer_ms,rtt_ms,fps,bitrate_kbps,packet_loss,resolution,codec\n'
    const body = this.rows.map(r =>
      `${r.ts},${r.elapsed},${r.uid},${r.e2e},${r.transport},${r.jitter},${r.rtt},${r.fps},${r.bitrate},${r.packetLoss},${r.resolution},${r.codec}`
    ).join('\n')
    const blob = new Blob([header + body], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `client_latency_${new Date().toISOString().slice(0,19).replace(/:/g,'-')}.csv`
    a.click()
    URL.revokeObjectURL(url)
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
    const elapsed = csvLog.startTime ? ((now - csvLog.startTime) / 1000).toFixed(1) : '0.0'
    for (const [uid, s] of Object.entries(stats)) {
      if (s.end2EndDelay == null) continue
      csvLog.add({
        ts: now,
        elapsed,
        uid,
        e2e: Math.round(s.end2EndDelay ?? 0),
        transport: Math.round(s.transportDelay ?? 0),
        jitter: Math.round(s.receiveDelay ?? 0),
        rtt: Math.round(rtt ?? 0),
        fps: Math.round(s.receiveFrameRate ?? 0),
        bitrate: Math.round(s.receiveBitrate ?? 0),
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

function StatsOverlay({ uid, stats, rtt }) {
  const s = stats[uid]
  const history = useLatencyHistory(uid, stats)
  const [showDetail, setShowDetail] = useState(false)

  if (!s) return null

  const e2eStats = history ? calcStats(history.e2e) : null
  const transportStats = history ? calcStats(history.transport) : null
  const jitterStats = history ? calcStats(history.jitter) : null

  return (
    <div className="stats-overlay" onClick={() => setShowDetail(v => !v)} style={{ pointerEvents: 'auto', cursor: 'pointer' }}>
      <div className="stats-title">Latency Stats {history ? `(${history.samples} samples)` : ''}</div>
      <div className="stats-row">
        <span>End-to-end</span>
        <span className="stats-val" style={{ color: latencyColor(s.end2EndDelay) }}>{fmt(s.end2EndDelay)} ms</span>
      </div>
      <div className="stats-row">
        <span>Transport</span>
        <span className="stats-val" style={{ color: latencyColor(s.transportDelay) }}>{fmt(s.transportDelay)} ms</span>
      </div>
      <div className="stats-row">
        <span>Jitter buffer</span>
        <span className="stats-val">{fmt(s.receiveDelay)} ms</span>
      </div>
      {rtt != null && (
        <div className="stats-row">
          <span>RTT (round-trip)</span>
          <span className="stats-val">{fmt(rtt)} ms</span>
        </div>
      )}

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
                <td>Transport</td>
                <td>{transportStats.min}</td>
                <td>{transportStats.avg}</td>
                <td>{transportStats.p95}</td>
                <td>{transportStats.max}</td>
              </tr>
              <tr>
                <td>Jitter</td>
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
    const payload = JSON.stringify(cmd)
    client.sendStreamMessage(new TextEncoder().encode(payload))
      .then(() => setLastCmd(cmd))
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
          Last: linear={lastCmd.linear} angular={lastCmd.angular}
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

function Viewer({ channel }) {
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
  // Log every stats update to CSV buffer
  useLatencyLogger(videoStats, rtt)

  if (joinError) {
    return <div className="status error">Failed to join: {joinError.message}</div>
  }

  if (!isConnected) {
    return <div className="status">Connecting to channel "{channel}"...</div>
  }

  return (
    <div className="viewer">
      <div className="status connected">
        Connected to "{channel}" — {remoteUsers.length} stream(s)
        <button
          className="toggle-stats"
          onClick={() => setShowStats((v) => !v)}
        >
          {showStats ? 'Hide Stats' : 'Show Stats'}
        </button>
        <button
          className="toggle-stats"
          onClick={() => csvLog.download()}
          title="Download latency CSV log"
        >
          Download CSV ({csvLog.rows.length} rows)
        </button>
      </div>
      <TeleopPanel
        teleopEnabled={teleopEnabled}
        lastCmd={lastCmd}
        robotStatus={robotStatus}
        sendTeleop={sendTeleop}
      />
      {remoteUsers.length === 0 && (
        <div className="status waiting">
          Waiting for streams... Make sure your GStreamer pipeline is running.
        </div>
      )}
      <div className="streams-grid">
        {videoTracks.map((track) => (
          <div key={track.getUserId()} className="stream-card">
            <RemoteVideoTrack
              track={track}
              play={true}
              style={{ width: '100%', height: '100%' }}
            />
            <div className="stream-label">UID: {track.getUserId()}</div>
            {showStats && <StatsOverlay uid={track.getUserId()} stats={videoStats} rtt={rtt} />}
          </div>
        ))}
      </div>
    </div>
  )
}

function App() {
  const [channel, setChannel] = useState(DEFAULT_CHANNEL)
  const [activeChannel, setActiveChannel] = useState(null)

  const handleJoin = (e) => {
    e.preventDefault()
    if (channel.trim()) {
      setActiveChannel(channel.trim())
    }
  }

  const handleLeave = () => {
    setActiveChannel(null)
  }

  return (
    <div className="app">
      <h1>Agora Stream Viewer</h1>

      {!activeChannel ? (
        <form className="join-form" onSubmit={handleJoin}>
          <label htmlFor="channel">Channel Name</label>
          <div className="input-row">
            <input
              id="channel"
              type="text"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              placeholder="Enter channel name"
            />
            <button type="submit">Join</button>
          </div>
        </form>
      ) : (
        <div>
          <button className="leave-btn" onClick={handleLeave}>
            Leave Channel
          </button>
          <AgoraRTCProvider client={client}>
            <Viewer channel={activeChannel} />
          </AgoraRTCProvider>
        </div>
      )}
    </div>
  )
}

export default App
