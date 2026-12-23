import type { MicMeter, RoomLike, RoomMaker } from './callTypes';

/** The media server's room (livekit-client, loaded only when a call starts) */
export const liveKit: RoomMaker = async () => {
    const lk = await import('livekit-client');
    const room = new lk.Room({ adaptiveStream: false, dynacast: false, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    // my microphone's loudness, from the track the call sends (a copy of it, so stopping the measure leaves the call's alone);
    // measured again when the microphone changes (another one picked, or turned back on)
    const meter = (): MicMeter => {
        let src: MediaStreamTrack | undefined;
        let an: ReturnType<typeof lk.createAudioAnalyser> | null = null;
        const drop = () => { if (an) void an.cleanup(); an = null; };
        return {
            level() {
                const track = room.localParticipant.getTrackPublication(lk.Track.Source.Microphone)?.audioTrack;
                const now = track?.mediaStreamTrack;
                if (now !== src) {
                    drop();
                    src = now;
                    if (track && now) { try { an = lk.createAudioAnalyser(track, { cloneTrack: true }); } catch { an = null; } }
                }
                return an && track && !track.isMuted ? an.calculateVolume() : 0;
            },
            stop: drop
        };
    };
    return { room: room as unknown as RoomLike, events: lk.RoomEvent as unknown as Record<string, string>, meter };
};
