#if os(iOS)
// Full-duplex iOS audio engine for realtime voice calls: hardware echo
// cancellation via .voiceChat, 16 kHz / 24 kHz Int16 mono PCM capture, and
// 24 kHz Int16 mono PCM streaming playback with immediate barge-in stop.
import AVFoundation
import Foundation

final class VoiceAudioEngine {
    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private let outputFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: VoiceProtocolCodec.outputSampleRate, channels: 1, interleaved: false)!
    private let lock = NSLock()

    private var converter: AVAudioConverter?
    private var captureTargetFormat: AVAudioFormat?
    private var captureBuffer = Data()
    private var chunkByteThreshold = 3_200 // ~100 ms of 16 kHz Int16 mono PCM
    private var muted = false
    private var running = false
    private var activeItem: (id: String, startedAt: TimeInterval, durationMs: Double)?

    private var onCapturedPCM: ((String) -> Void)?
    private var onInterrupted: (() -> Void)?
    private var interruptionObserver: NSObjectProtocol?

    func start(
        inputSampleRate: Double,
        onCapturedPCM: @escaping (String) -> Void,
        onInterrupted: @escaping () -> Void
    ) throws {
        stop()
        self.onCapturedPCM = onCapturedPCM
        self.onInterrupted = onInterrupted

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try? session.setPreferredSampleRate(VoiceProtocolCodec.outputSampleRate)
        try? session.setPreferredIOBufferDuration(0.02)
        try session.setActive(true)

        let inputNode = engine.inputNode
        try? inputNode.setVoiceProcessingEnabled(true)

        if !engine.attachedNodes.contains(playerNode) {
            engine.attach(playerNode)
        }
        engine.connect(playerNode, to: engine.mainMixerNode, format: outputFormat)

        let hardwareFormat = inputNode.outputFormat(forBus: 0)
        guard let targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: inputSampleRate,
            channels: 1,
            interleaved: true
        ), let converter = AVAudioConverter(from: hardwareFormat, to: targetFormat) else {
            throw VoiceValidationError(message: "无法初始化麦克风音频格式转换器。")
        }

        lock.lock()
        self.converter = converter
        self.captureTargetFormat = targetFormat
        self.captureBuffer = Data()
        self.chunkByteThreshold = max(640, Int(inputSampleRate / 10.0) * 2)
        self.muted = false
        self.running = true
        lock.unlock()

        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1_024, format: hardwareFormat) { [weak self] buffer, _ in
            self?.handleInputBuffer(buffer)
        }

        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: .main
        ) { [weak self] notification in
            guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  raw == AVAudioSession.InterruptionType.began.rawValue else { return }
            self?.onInterrupted?()
        }

        engine.prepare()
        try engine.start()
        playerNode.play()
    }

    func setMuted(_ muted: Bool) {
        lock.lock()
        self.muted = muted
        if muted { captureBuffer.removeAll(keepingCapacity: true) }
        lock.unlock()
    }

    func play(itemId: String, base64PCM: String) {
        guard let data = Data(base64Encoded: base64PCM), data.count >= 2 else { return }
        let frameCount = data.count / 2
        guard let buffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: AVAudioFrameCount(frameCount)),
              let channel = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = AVAudioFrameCount(frameCount)

        data.withUnsafeBytes { raw in
            let samples = raw.bindMemory(to: Int16.self)
            for i in 0..<frameCount {
                let sample = Int16(littleEndian: samples[i])
                channel[i] = Float(sample) / 32_768.0
            }
        }

        let durationMs = (Double(frameCount) / VoiceProtocolCodec.outputSampleRate) * 1_000.0
        let now = Date().timeIntervalSinceReferenceDate

        lock.lock()
        guard running else {
            lock.unlock()
            return
        }
        if let current = activeItem, current.id == itemId {
            activeItem = (itemId, current.startedAt, current.durationMs + durationMs)
        } else {
            activeItem = (itemId, now, durationMs)
        }
        lock.unlock()

        if !playerNode.isPlaying && engine.isRunning {
            playerNode.play()
        }
        playerNode.scheduleBuffer(buffer, completionHandler: nil)
    }

    func interrupt() -> (itemId: String, playedMs: Int)? {
        lock.lock()
        let current = activeItem
        activeItem = nil
        lock.unlock()

        playerNode.stop()
        if engine.isRunning {
            playerNode.play()
        }

        guard let current else { return nil }
        let elapsedMs = max(0, (Date().timeIntervalSinceReferenceDate - current.startedAt) * 1_000.0)
        return (current.id, Int(min(current.durationMs, elapsedMs).rounded()))
    }

    func stop() {
        lock.lock()
        let wasRunning = running
        running = false
        converter = nil
        captureTargetFormat = nil
        captureBuffer.removeAll(keepingCapacity: false)
        activeItem = nil
        lock.unlock()

        if let observer = interruptionObserver {
            NotificationCenter.default.removeObserver(observer)
            interruptionObserver = nil
        }

        onCapturedPCM = nil
        onInterrupted = nil

        if wasRunning || engine.isRunning {
            engine.inputNode.removeTap(onBus: 0)
            playerNode.stop()
            engine.stop()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func handleInputBuffer(_ inputBuffer: AVAudioPCMBuffer) {
        lock.lock()
        guard running, !muted, let converter, let targetFormat = captureTargetFormat else {
            lock.unlock()
            return
        }
        let ratio = targetFormat.sampleRate / inputBuffer.format.sampleRate
        let capacity = AVAudioFrameCount(max(1, Int(ceil(Double(inputBuffer.frameLength) * ratio)) + 32))
        lock.unlock()

        guard let outputBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
        var consumed = false
        var error: NSError?
        converter.convert(to: outputBuffer, error: &error) { _, outStatus in
            if consumed {
                outStatus.pointee = .noDataNow
                return nil
            }
            consumed = true
            outStatus.pointee = .haveData
            return inputBuffer
        }

        guard error == nil, outputBuffer.frameLength > 0, let int16Ptr = outputBuffer.int16ChannelData?[0] else {
            return
        }

        let byteCount = Int(outputBuffer.frameLength) * 2
        let chunk = Data(bytes: int16Ptr, count: byteCount)

        var readyPayload: String?
        lock.lock()
        captureBuffer.append(chunk)
        if captureBuffer.count >= chunkByteThreshold {
            readyPayload = captureBuffer.base64EncodedString()
            captureBuffer.removeAll(keepingCapacity: true)
        }
        let callback = onCapturedPCM
        lock.unlock()

        if let readyPayload {
            callback?(readyPayload)
        }
    }
}
#endif
