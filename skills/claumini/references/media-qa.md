# Media QA beyond asking Gemini

Gemini is the judge for what only a listener can tell: a mispronounced name, a wrong stress, an odd pause, a glitch, whether a video looks right. Many other checks are cheaper, faster and repeatable without any model. Run those first, and send Gemini only what is left.

Contents:

- [Checks that need no model](#checks-that-need-no-model)
- [Diffing a recording against its text with speech recognition](#diffing-a-recording-against-its-text-with-speech-recognition)
- [Looking at a video yourself](#looking-at-a-video-yourself)
- [Splitting long recordings](#splitting-long-recordings)
- [Who checks what](#who-checks-what)

## Checks that need no model

`scripts/audio_checks.mjs` (needs ffmpeg) measures each recording in one pass:

```bash
node scripts/audio_checks.mjs --text chapter3.txt chapter3-take1.mp3 chapter3-take2.mp3 chapter3-take3.mp3
```

It prints one JSON line with, per file: `seconds`, `pauses` inside the recording (start, end, length), `max_volume_db`, `clipped_samples`, `loudness_lufs` (integrated loudness), `true_peak_dbfs`, `words_per_minute` (with `--text`) and `flags`:

- `long_pause`: a pause inside the recording of at least `--long-pause` seconds (default 2.5). In generated speech this is often a stalled or dropped sentence: ask Gemini about that stretch, or render it again.
- `clipping`: samples at full scale. A few may be inaudible; many mean distortion. Lower the gain where the audio is produced.
- `rate_outlier` (three or more files with `--text`): words per minute more than 15% away from the median. A take that is much faster than the others usually skipped text; a much slower one repeated or stalled.

`loudness_spread_lu` is the gap between the loudest and quietest file. Chapters of one book should sound equally loud; a spread of more than a few LU is audible when listening straight through.

To build your own checks, these are the ffmpeg commands underneath (they report on stderr):

```bash
ffprobe -v error -show_entries format=duration -of csv=p=0 take.mp3               # length in seconds
ffmpeg -hide_banner -nostats -i take.mp3 -af silencedetect=noise=-50dB:d=1 -f null -  # "silence_start: 3" / "silence_end: 5.5 | silence_duration: 2.5"
ffmpeg -hide_banner -nostats -i take.mp3 -af volumedetect -f null -                  # "max_volume: 0.0 dB" and "histogram_0db: N" mean clipping
ffmpeg -hide_banner -nostats -i take.mp3 -af ebur128=peak=true -f null -             # summary: "I: -16.0 LUFS", "Peak: -1.2 dBFS"
```

## Diffing a recording against its text with speech recognition

When the user has a local speech recognizer, it finds skipped, added and substituted words for free, with timestamps, and gives the same answer every time:

1. **Transcribe with word timestamps.** For example faster-whisper in Python: `WhisperModel("large-v3").transcribe(path, language="en", word_timestamps=True)` yields segments whose `words` have `word`, `start` and `end`. The OpenAI `whisper` command line takes `--word_timestamps True --output_format json`; whisper.cpp writes word-level JSON with `-ml 1 -oj` from 16 kHz mono WAV (`ffmpeg -i take.mp3 -ar 16000 -ac 1 take.wav`). Set the language explicitly.
2. **Normalize both sides the same way**: lowercase (with the language's rules, for example Turkish dotted and dotless i), strip punctuation, and write numbers, abbreviations and symbols the way they are spoken. Most false alarms come from "1923" against "nineteen twenty-three".
3. **Diff the word lists** (Python's `difflib.SequenceMatcher`, or any longest-common-subsequence diff) and report each insert, delete and replace with the time of the nearest recognized word.

Speech recognition hears what it expects: it quietly "corrects" a mispronounced name or a wrong stress to the right word, and it says nothing about intonation, pauses or glitches. So treat its diff as one source of findings, and send Gemini the stretches it flags plus the questions only a listener can answer.

## Looking at a video yourself

You can see images, so for many video questions you need no Gemini call at all:

```bash
ffmpeg -ss 00:01:23 -i demo.mp4 -frames:v 1 frame-1m23s.png                    # the frame at 1:23
ffmpeg -i demo.mp4 -vf "fps=1/5,scale=320:-1,tile=4x3" -frames:v 1 sheet.png    # 12 tiles, one every 5 s, in reading order
ffmpeg -i demo.mp4 -vf "select='gt(scene,0.3)',showinfo" -f null - 2>&1 | grep -o "pts_time:[0-9.]*"   # times of scene cuts
```

A contact sheet like `sheet.png` shows a whole short video in one image; look at it, then pull single frames where something needs a closer look. Gemini is still the better choice when the question involves sound, speech, motion or many minutes of footage.

## Splitting long recordings

Ask about a few minutes at a time: answers are more precise, a failed request costs less, and timestamps stay accurate. Cut parts that overlap a little, so nothing is lost at a cut:

```bash
# 5-minute parts with 15 seconds of overlap: part k starts at k * 285 s
ffmpeg -ss 0   -t 300 -i chapter.mp3 -c copy part0.mp3
ffmpeg -ss 285 -t 300 -i chapter.mp3 -c copy part1.mp3
ffmpeg -ss 570 -t 300 -i chapter.mp3 -c copy part2.mp3
```

- Keep each file under about 20 MB: agy has failed on larger audio files. Speech stays clear in mono at 16 kHz, which makes files much smaller: `ffmpeg -i chapter.wav -ac 1 -ar 16000 -b:a 48k chapter.mp3`.
- Add the part's start to every timestamp Gemini reports for it, to get the time in the whole recording.
- Findings in an overlap can come twice; keep one when the time and the text match.
- For a narration check, send each part with the full text and say which part it is ("part 2 of 4, starting at 4:45; find where it begins in the text"). Better still, if the audio is produced paragraph by paragraph, check paragraph by paragraph: then each recording has its exact text.

## Who checks what

| Question | Cheapest reliable check |
|---|---|
| Is anything cut off, stalled, clipped, too quiet or too loud? | `audio_checks.mjs` |
| Were words skipped, added or replaced? | speech recognition diff, then Gemini on the flagged stretches |
| Is a name pronounced right? Is the stress or intonation natural? | Gemini (`schemas/narration-check.schema.json`) |
| Does a screen show the right thing at a given moment? | a frame or a contact sheet you look at yourself |
| What happens across a long video, with sound? | Gemini (`schemas/media-review.schema.json`) |
