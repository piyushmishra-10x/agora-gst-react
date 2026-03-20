import { useState } from 'react'
import AgoraRTC from 'agora-rtc-sdk-ng'
import {
  AgoraRTCProvider,
  useJoin,
  useRemoteUsers,
  useRemoteVideoTracks,
  RemoteVideoTrack,
} from 'agora-rtc-react'
import './App.css'

const APP_ID = '89bfa55ce22e4cd8af5451c23a45769d'
const DEFAULT_CHANNEL = 'gmsl_cam'

const client = AgoraRTC.createClient({ mode: 'live', codec: 'h264' })

function Viewer({ channel }) {
  const { isConnected, error: joinError } = useJoin({
    appid: APP_ID,
    channel,
    token: null,
  })

  const remoteUsers = useRemoteUsers()
  const { videoTracks } = useRemoteVideoTracks(remoteUsers)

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
      </div>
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
