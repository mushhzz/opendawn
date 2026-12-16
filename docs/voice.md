# Dictation, voice messages and voice chat

## Set up offline transcription

The movable Mac application already includes the speech model. For source installations, run the following command once from the project directory to cache the [Whisper base.en ONNX model](https://huggingface.co/onnx-community/whisper-base.en) and tokenizer. The setup download uses roughly 77 MiB in `.local/voice`. To put it elsewhere, set `OPENDAWN_VOICE_DIR` to the same directory for setup and for the app server.

```sh
node scripts/voice-setup.mjs
```

Transcription uses the English quantized model on the CPU. The server checks for the expected model files and starts an isolated speech process on demand. [Remote model downloads](https://huggingface.co/docs/transformers.js/api/env) are disabled inside that process. A missing or incomplete model produces a setup error. If a cached file was damaged, run setup against a fresh directory and point the server at it.

The transcription service accepts up to three minutes of 16 kHz mono signed 16-bit little-endian PCM. It keeps the recording in memory and processes one clip at a time, with at most two further clips waiting. The model uses overlapping 30-second windows and releases its process after one minute idle. A clip that takes more than two minutes of active processing times out. Silence can produce an empty transcript.

## Choose how to speak

**Dictation** starts when you select the microphone in the composer. Choose the checkmark to insert the transcript in your draft. Cancel or press Escape to discard it. Check names, numbers and instructions before sending.

**Voice message** sends a separate recorded turn. Your current typed draft stays in the composer.

1. Open **Voice options → Record voice message** beside the microphone. On a small screen use **Add to chat → Record voice message**. Choose **Record** to request microphone access. Choose **Stop recording** or let it stop at three minutes.
2. Choose **Play recording** to listen. Drag across the waveform or use the left and right arrow keys on the playback slider to skip five seconds. **Record again** replaces this take. **Clear** discards it.
3. Check the local transcript and edit it as needed. Choose **Type instead** to stop waiting for transcription. If recognition fails, choose **Retry transcription** or type the words yourself. You can record and type your own transcript without installing Whisper.
4. Choose **Send** to save the recording in local chat history and send the reviewed text to the selected model. A nonempty transcript is required. The audio stays on this device, including when you use an [online provider](models.md). The provider can receive your transcript.

A sent message displays a waveform, a seek slider and a speed control that cycles through 1×, 1.5× and 2×. Deleting the message, removing its channel or resetting the workspace deletes the associated clip. The workspace JSON export includes the transcript and playback metadata, and omits the audio. A full private backup of the data directory retains recordings.

Unsent recordings use temporary local playback URLs. Closing the dialog, pressing Escape or hiding the workspace stops playback and discards the unsent take. If sending fails, keep the dialog open to retry. OpenDawn pauses earlier voice messages when you open the recorder or start the microphone for dictation or voice chat.

**Voice chat** opens from **Talk with OpenDawn** or Control-Command-T in the running app. In the [Mac window](mac.md), you can also choose **View → Talk with OpenDawn**. Opening the panel leaves the microphone off. Check the conversation and model, then choose **Start voice chat**.

- Voice chat sends each transcript automatically after a short pause. **Send now** finishes a thought early. People nearby may be transcribed too. Once sent, text follows normal chat history and model settings, including any [online provider](models.md) you selected.
- A microphone indicator and waveform show when the recorder is listening. The device is released before transcription and playback. Choose **Mute microphone** to discard the unfinished turn. Choose **Resume** or **Unmute microphone** to continue.
- Spoken replies use voices the system reports as local. Mute spoken replies separately, turn on the transcript, or choose **Interrupt** to stop playback. With no local voice, responses appear as text.
- **End voice chat** or Escape closes the call. A call ends after an hour, including paused time. Ninety seconds of silence while listening or ninety seconds muted also ends it. Waiting for an answer and playing a reply do not count as silence. An unfinished recording or late transcript is discarded. Already sent text stays in chat.

## Mac permissions and privacy

The app only asks for microphone access after a microphone action. Its private WebKit window checks a trusted click or keyboard activation in the main local workspace, the exact loopback origin and the foreground window before allowing WebKit to prompt. Camera and combined camera-and-microphone requests are denied. Taking a window screenshot is a separate explicit action. See Apple’s [microphone usage description](https://developer.apple.com/documentation/bundleresources/information-property-list/nsmicrophoneusagedescription) and [WebKit permission delegate](<https://developer.apple.com/documentation/webkit/wkuidelegate/webview(_:requestmediacapturepermissionfor:initiatedbyframe:type:decisionhandler:)>).

OpenDawn pauses calls and cancels dictation when the workspace is hidden. This includes minimizing, closing or fully covering the Mac window. Return to the window and explicitly resume to continue. Mac sleep, display sleep and switching away from your login session end the call.

If permission was denied, check **System Settings → Privacy & Security → Microphone** for OpenDawn. If the embedded runtime cannot record, choose **File → Open in Browser** and select the microphone in that browser. Each browser manages its own permission.

## Verification

Run these checks with local Playwright Chromium and WebKit binaries installed.

```sh
node --test tests/voice-client*.test.ts
scripts/macos/test.sh
```

The client fixtures substitute software audio and synthetic media. Voice message tests compare a generated WAV with the local storage format and exercise muted playback, seeking, transcript edits, retry, explicit send and cleanup in Chromium and WebKit. The WebKit fixture exercises the same gesture script as the Mac app, refusal and retry, the keyboard shortcut, mute, inactivity, time limits and late transcripts. It skips if the Playwright WebKit binary is missing. The Mac command type-checks the window and runs the native origin and permission policy with headless fixtures. These checks leave the real microphone, camera and display untouched. The actual macOS prompt, physical audio quality and WebKit’s isolated content world still need verification in a user-approved live session.

The transcription service has separate tests.

```sh
node --test tests/voice.test.ts
OPENDAWN_TEST_SPEECH=1 node --test tests/voice.test.ts
```

The first command checks format and length validation, missing files and, when the model is installed, the queue limit and silence. The second also synthesizes a spoken passage with macOS `say` and converts it with FFmpeg. It verifies recognition at both ends of a clip longer than 30 seconds and removes the temporary audio. It requires macOS, FFmpeg and the cached model. It does not access the microphone.
