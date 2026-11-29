import AVFoundation
import Capacitor
import Speech
import UIKit

/// The WebView receives the completed transcript only. The speech recognizer
/// requires on-device processing and the audio is held in memory by iOS.
@objc(FlybotsDictationPlugin)
@MainActor
final class FlybotsDictationPlugin: CAPPlugin, CAPBridgedPlugin {
    nonisolated let identifier = "FlybotsDictation"
    nonisolated let jsName = "FlybotsDictation"
    nonisolated var pluginMethods: [CAPPluginMethod] {
        [
            CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        ]
    }

    private var pending: CAPPluginCall?
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var engine: AVAudioEngine?
    private var audioSessionActive = false
    private var deadline: Task<Void, Never>?
    private var transcript = ""

    override nonisolated func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(enteredBackground),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(audioInterrupted(_:)),
            name: AVAudioSession.interruptionNotification, object: nil)
    }

    @objc nonisolated func start(_ call: CAPPluginCall) {
        guard accept(call) else { return }
        Task { @MainActor in
            guard pending == nil else {
                call.reject("Dictation is already running. Stop it before starting again.", "busy")
                return
            }
            guard let recognizer = dictationRecognizer() else {
                call.reject("On-device dictation is unavailable for your current language. Choose another device language or type your message.", "unavailable")
                return
            }
            pending = call
            let authorization = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
            }
            guard pending === call else { return }
            guard authorization == .authorized else {
                complete(error: "Allow speech recognition for Flybots in Settings, or type your message.")
                return
            }
            let microphoneAllowed = await AVAudioApplication.requestRecordPermission()
            guard pending === call else { return }
            guard microphoneAllowed else {
                complete(error: "Allow microphone access for Flybots in Settings, or type your message.")
                return
            }
            guard UIApplication.shared.applicationState != .background else {
                complete()
                return
            }
            guard recognizer.isAvailable else {
                complete(error: "Speech recognition is temporarily unavailable. Try again or type your message.")
                return
            }
            do {
                try listen(using: recognizer, for: call)
            } catch {
                complete(error: "Flybots could not start the microphone. Check that a microphone is available, then try again.")
            }
        }
    }

    @objc nonisolated func stop(_ call: CAPPluginCall) {
        guard accept(call) else { return }
        Task { @MainActor in
            if let pending { finishRecording(for: pending) }
            call.resolve()
        }
    }

    @objc nonisolated func cancel(_ call: CAPPluginCall) {
        guard accept(call) else { return }
        Task { @MainActor in
            complete()
            call.resolve()
        }
    }

    private nonisolated func accept(_ call: CAPPluginCall) -> Bool {
        guard !call.options.isEmpty else { return true }
        call.reject("Dictation calls take no options. Reopen Flybots and try again.", "invalid_request")
        return false
    }

    @objc private nonisolated func enteredBackground() {
        Task { @MainActor in complete() }
    }

    @objc private nonisolated func audioInterrupted(_ notification: Notification) {
        guard let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              type == AVAudioSession.InterruptionType.began.rawValue else { return }
        Task { @MainActor in
            guard engine != nil else { return }
            complete(text: transcript, error: "Dictation was interrupted. Try again or type your message.")
        }
    }

    private func dictationRecognizer() -> SFSpeechRecognizer? {
        // WKWebView's editable content view owns the native text input mode.
        func keyboardLanguage(in view: UIView) -> String? {
            if view.isFirstResponder { return view.textInputMode?.primaryLanguage }
            for child in view.subviews {
                if let language = keyboardLanguage(in: child) { return language }
            }
            return nil
        }
        if let webView, let language = keyboardLanguage(in: webView), language != "emoji" {
            // Chinese keyboard tags identify the script, while Speech's
            // matching locales identify the region.
            let identifier: String
            switch language {
            case "zh-Hans": identifier = "zh-CN"
            case "zh-Hant": identifier = "zh-TW"
            default: identifier = language
            }
            if let preferred = SFSpeechRecognizer(locale: Locale(identifier: identifier)),
               preferred.supportsOnDeviceRecognition {
                return preferred
            }
        }
        guard let fallback = SFSpeechRecognizer(), fallback.supportsOnDeviceRecognition else { return nil }
        return fallback
    }

    private func listen(using recognizer: SFSpeechRecognizer, for call: CAPPluginCall) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement)
        try session.setActive(true)
        audioSessionActive = true

        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw CocoaError(.featureUnsupported)
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.addsPunctuation = true

        self.engine = engine
        self.request = request
        self.recognizer = recognizer
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }
        recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let finished = result?.isFinal == true
            let failure = error as NSError?
            let silence = failure?.domain == "kAFAssistantErrorDomain" && failure?.code == 1110
            Task { @MainActor in
                guard let self, self.pending === call else { return }
                if let text { self.transcript = text }
                if finished || failure != nil {
                    let message = failure != nil && !silence && self.engine != nil
                        ? "Speech recognition stopped unexpectedly. Try dictating again." : nil
                    self.complete(text: self.transcript, error: message)
                }
            }
        }
        engine.prepare()
        try engine.start()
        deadline = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(55))
            guard !Task.isCancelled, let self else { return }
            self.finishRecording(for: call)
        }
    }

    private func finishRecording(for call: CAPPluginCall) {
        guard pending === call else { return }
        guard recognitionTask != nil else {
            complete()
            return
        }
        guard engine != nil else { return }
        stopAudio()
        deadline?.cancel()
        deadline = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, let self, self.pending === call else { return }
            self.complete(text: self.transcript)
        }
    }

    private func stopAudio() {
        if let engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
            request?.endAudio()
        }
        if audioSessionActive {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            audioSessionActive = false
        }
    }

    private func complete(text: String = "", error: String? = nil) {
        guard let call = pending else { return }
        pending = nil
        deadline?.cancel()
        deadline = nil
        stopAudio()
        recognitionTask?.cancel()
        recognitionTask = nil
        request = nil
        recognizer = nil
        transcript = ""

        if text.isEmpty, let error {
            call.reject(error, "unavailable")
        } else {
            call.resolve(["text": text])
        }
    }
}
