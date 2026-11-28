# Speech-to-text service for Second Self: research report

Written 2026-11-28. Research only: no code was changed, no account was created, and no transcription API was called.

## What this report is for

Second Self is a one-user journaling app. It transcribes voice and video recordings that run from 10 seconds to more than 90 minutes: one English speaker, casual speech, recorded while walking, with background noise. Today it sends audio to OpenAI `whisper-1`, which returns a start and end time for every word but a confidence value only for each segment (`apps/api/src/ai/providers/openai.ts`). The app also splits long files itself with ffmpeg, because OpenAI accepts at most 25 MB per request.

The owner wants a dedicated service that gives, in order of weight:

1. a start and end time for every word;
2. a confidence value for every word;
3. long files without the app splitting them (limits, synchronous or asynchronous, upload or URL; the storage bucket is private, presigned links are possible);
4. accuracy on noisy, casual, single-speaker English;
5. punctuation and paragraph breaks;
6. privacy: retention, training on customer data, opt-out, zero retention, processing region;
7. price per audio hour;
8. other languages and language switches inside one recording (reported only);
9. ease of use from Node 22.

Speaker separation (diarisation) is not needed. Low-latency streaming is noted separately because a later phase wants live conversation.

Every fact below comes from a vendor page or benchmark page opened on 2026-11-28 and listed under Sources. Where a page was silent or ambiguous, the report says so and the item is repeated under "Not verified".

## Summary and recommendation

**One fact changes the timing of this decision.** OpenAI's docs mark `whisper-1`, `gpt-4o-transcribe` and `gpt-4o-mini-transcribe` as deprecated, with shutdown on **26 February 2027**. The recommended replacement, `gpt-transcribe`, has no documented word timestamps: the guide says word timestamps are available from "the deprecated `whisper-1` model ... until February 26, 2027". The app has to move off `whisper-1` within three months whatever is chosen here.

**First choice: AssemblyAI, model `assemblyai-stt-3-7`.** The deciding facts:

- It meets requirements 1 to 3 in one request. Each word carries `start` and `end` (integer milliseconds) and `confidence` (0 to 1). One file can be up to 10 hours and 5 GB by URL, or 2.2 GB by direct upload.
- It is the more accurate of the two finalists on the one independent benchmark that covers both: 2.51% word error rate on the Artificial Analysis index, against 5.18% for Deepgram Nova-3.
- Punctuation is on by default, a `/paragraphs` endpoint returns paragraph breaks, the price is $0.21 per audio hour, and there is an official Node SDK.

**Runner-up to benchmark against it: Deepgram, model `nova-3`.** The deciding facts:

- It is the only service whose docs define per-word confidence as a calibrated probability ("a confidence of 0.93 means the model estimates a 93% chance the word is correct"). That is the exact gap this research exists to close.
- It has the strongest privacy control available without an enterprise contract: `mip_opt_out=true` on a request means nothing is stored after the response is returned. A plain synchronous call accepts a 2 GB file and returns words, confidence and paragraphs in one response.
- Its weak point is accuracy on the independent benchmark (5.18%), roughly twice AssemblyAI's error rate. None of that benchmark's audio resembles a noisy walking monologue, so only a test on the owner's own recordings settles it.

**What would change the recommendation:**

- If Deepgram's error rate on the owner's recordings is close to AssemblyAI's, prefer Deepgram: better-defined confidence, zero retention per request, and a simpler synchronous call.
- If both make too many errors on the walking recordings, add ElevenLabs Scribe v3 to the test. It has the best independent score of all candidates (1.95%) and the largest single-file limit (15 hours, 5 GB) at $0.20 per hour. It is not a finalist because zero retention is for enterprise customers only, its docs describe no paragraph output, and its per-word value is a log probability (`logprob`) that the app would convert with `exp()`.
- If the owner journals in a language outside the 32 that `assemblyai-stt-3-7` supports, the request has to list a fallback model (`["assemblyai-stt-3-7", "universal-2"]`), and accuracy for that language should be tested separately.
- If transcripts must never rest on a vendor's servers, AssemblyAI's asynchronous API does not qualify: it keeps transcripts for 30 days by default (shorter with a time-to-live setting, or the app deletes each transcript after fetching it). Deepgram with opt-out does qualify.

**Two cautions for the benchmark itself.** AssemblyAI lets only paid accounts opt out of model training ("Free users do not have the ability to opt out"), so move to a paid plan and switch the opt-out on before uploading real journal audio. Deepgram keeps audio and transcripts for model training by default, so send `mip_opt_out=true` on every request from the first one.

**Ruled out, with the reason:**

- Mistral Voxtral 3: no word timestamps ("Word timestamps are gone"), no word confidence.
- Google Cloud Speech-to-Text Chirp 3: the word confidence value "isn't truly a confidence score"; batch jobs are limited to 20 minutes when word timestamps are on; batch input must be a Google Cloud Storage object.
- Gemini 3.5 Transcribe: 30 minutes per request with word timestamps; no word confidence documented.
- Groq-hosted Whisper: word entries carry only the word and its times; confidence stays per segment, as with `whisper-1`.
- OpenAI `gpt-transcribe`: no documented word timestamps or word confidence; 25 MB limit.
- Speechmatics: meets requirements 1 to 3 only with the Enhanced model at $0.75 per hour, and has no paragraph output.
- Gladia: per-request limit of 135 minutes, close to the app's longest recordings; self-serve accounts are opted in to model training by default.

## Comparison table

Prices are list prices for the pay-as-you-go tier, converted to one audio hour. "Indep. WER" is the Artificial Analysis word error rate index (non-streaming, version 2.2, lower is better), the only independent benchmark opened that covers nearly all candidates; see "Accuracy evidence" for what it does and does not measure.

| Service and model | 1. Word start/end | 2. Per-word confidence | 3. Longest file without chunking; mode; input | 4. Indep. WER | 5. Punctuation / paragraphs | 6. Privacy | 7. Price per audio hour | 8. Languages / switching | 9. Node 22 | Streaming |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **AssemblyAI** `assemblyai-stt-3-7` | Yes: `start`, `end` (ms) | Yes: `confidence`, 0 to 1; called a "confidence score", not stated to be a calibrated probability | 10 h, 5 GB by URL; 2.2 GB by upload. Asynchronous (poll or webhook). URL or upload | 2.51% | Punctuation on by default; paragraphs from a separate endpoint | Paid accounts can opt out of training at no cost; free accounts cannot. Audio deleted after 24 to 48 h, transcripts after 30 days, or sooner by setting or by API. No zero retention for this API. US default, EU endpoint | $0.21 | 32 languages, switches handled natively; 99 with `universal-2` fallback | Official SDK `assemblyai` | Yes |
| **Deepgram** `nova-3` | Yes: `start`, `end` (s) | Yes: `confidence`, 0 to 1, documented as a calibrated probability | 2 GB; no duration limit stated. Synchronous (must finish processing in 10 min) or asynchronous by callback. URL or upload | 5.18% | `smart_format=true` gives punctuation and paragraphs | Kept and used for training by default; `mip_opt_out=true` per request gives zero retention. US, EU, Australia, India endpoints | $0.258 (English); $0.312 (multilingual) | 55 languages in multilingual mode, per-word language tag | Official SDK `@deepgram/sdk` | Yes |
| **ElevenLabs** `scribe_v3` | Yes: `start`, `end` (s) | Yes: `logprob`, a log probability (minus infinity to 0), not a 0 to 1 value | 15 h, 5 GB. Synchronous, or asynchronous by webhook. Upload or `source_url` | 1.95% | Punctuation appears in the docs' example but is not described; no paragraph output documented | Data kept by default; privacy policy allows training with an account opt-out. Zero retention is enterprise only. Region page could not be opened | $0.20 | 90+ languages; secondary-language hint for mixed audio | Official SDK `@elevenlabs/elevenlabs-js` | Yes (Scribe v3 Live) |
| **Speechmatics** `enhanced` | Yes: `start_time`, `end_time` | Yes: `confidence` (Enhanced and Standard only; "Not yet" on Melia 1) | 1 GB in the request body, larger by URL; no duration limit stated. Asynchronous job. URL or upload | 4.05% | Punctuation yes; no paragraphs (only an end-of-sentence flag) | Not used for training unless you opt in for a 33% discount. Batch data deleted after 7 days or sooner by API. EU, US, Australia | $0.75 (Standard $0.45; Melia 1 $0.24) | One language per job on Enhanced; Melia 1 switches across 55+ but has no confidence | Official JavaScript batch client | Yes |
| **Gladia** `solaria-3` / `solaria-1` | Yes: `start`, `end` (s) | Yes: `confidence` ("1 = 100% confident") | 135 min, 1000 MB. Asynchronous job. URL or upload | 3.23% / 4.07% | Punctuation yes; sentence segmentation; no paragraphs documented | Self-serve: training "Opt-in by default (free opt-out anytime)". Paid accounts keep audio and transcripts 3 weeks. Zero retention is enterprise only. Region not stated | €0.16 / €0.27 | Solaria-3: 5 languages, no switching. Solaria-1: 100+, switching | Official SDK `@gladiaio/sdk` | Yes (Solaria-1) |
| **Google Cloud STT** `chirp_3` | Yes, with a stated small accuracy cost | No: "The API returns a value, but it isn't truly a confidence score" | 20 min per batch job with word timestamps (1 h without). Asynchronous. Google Cloud Storage object only | 4.32% | Automatic punctuation and capitalisation; no paragraphs | No logging or training unless opted in. Batch transcripts kept about 5 days. Regional endpoints | $0.96 standard; $0.18 dynamic batch (see note) | Detects the dominant language; many languages | Client library not checked; needs a Google Cloud project and bucket | Yes |
| **Mistral** `voxtral-mini-transcribe-3-0` | **No**: segment times only; `word` returns an error | No | Not relevant given the above | 2.22% (Small: 2.09%) | Not checked | Zero retention can be requested on pay-as-you-go | $0.21 (Small $0.24) | 50+ languages | REST (SDK not checked) | Yes |
| **Groq** `whisper-large-v3` | Yes | No: word entries hold "only word, start, and end"; `avg_logprob` is per segment | 25 MB attached (100 MB on the paid developer tier), or a URL; no duration limit stated. Synchronous | 4.62% (turbo variant) | Not described | Not kept by default except up to 30 days for abuse checks; any customer can switch on zero retention. US | $0.111 (turbo $0.04) | Multilingual; switching not described | REST, OpenAI-compatible endpoint | Not documented on the page opened |
| **OpenAI** `whisper-1` (today, baseline) | Yes | No: per segment only | 25 MB. Synchronous. Upload only | 4.06% | Not described in the docs; the handoff reports unpunctuated output as a problem | Not used for training; no abuse-log retention on this endpoint; zero-retention eligible | $0.36 | Multilingual; one language hint | Official SDK `openai` (in use) | No |
| **OpenAI** `gpt-transcribe` (baseline) | Not documented | Not documented | 25 MB. Synchronous. Upload only | 3.31% | Not described | Same as above | $0.27 | Takes a list of expected languages | Official SDK `openai` | Separate model `gpt-live-transcribe` |
| **Gemini** `gemini-3.5-transcribe` (baseline) | Yes: `start_offset`, `end_offset` | Not documented | 30 min per request with word timestamps (1 h without). Synchronous. Files API upload | 2.60% | Punctuation yes; paragraphs only in "smart" mode, which cannot return timestamps | Paid tier: not used to improve products. Free tier: used | About $0.30 (blended estimate) | 85+ languages, switching | JavaScript examples in docs | Yes (`gemini-3.5-transcribe-live`) |

Arithmetic for the prices that are listed per minute:

- Deepgram Nova-3, pre-recorded, pay as you go: $0.0043 per minute x 60 = $0.258 per hour (English); $0.0052 x 60 = $0.312 (multilingual). The Growth tier ($4,000 a year prepaid) is $0.0036 x 60 = $0.216.
- Google Cloud Speech-to-Text V2, standard recognition: $0.016 per minute x 60 = $0.96 per hour for the first 500,000 minutes a month. Dynamic batch: $0.003 x 60 = $0.18.
- Mistral: $0.0035 x 60 = $0.21 (Mini Transcribe 3); $0.004 x 60 = $0.24 (Small Transcribe 3).
- OpenAI: `whisper-1` $0.006 x 60 = $0.36; `gpt-transcribe` $0.0045 x 60 = $0.27.
- Gemini 3.5 Transcribe: the pricing page gives "an effective blended rate of ~$0.005 per min", so about $0.005 x 60 = $0.30. Billing is by tokens (audio in at $2.00 per million tokens, text out at $12.00), so the real figure varies with how much is said.
- AssemblyAI, ElevenLabs, Speechmatics, Gladia and Groq list prices per hour directly.

At these prices cost is not a deciding factor for one person. Fifty hours of recordings a year costs about $10.50 at AssemblyAI and about $12.90 at Deepgram.

## Accuracy evidence

No benchmark opened measures the app's actual conditions (one speaker, casual speech, walking, wind and traffic). Treat every number here as a reason to shortlist a service, not as a prediction.

**Independent.**

- Artificial Analysis speech-to-text index (AA-WER v2.2, non-streaming, 73 models). It averages word error rate over about 8 hours of audio from three sets: its own AA-AgentTalk (50%), VoxPopuli (25%, parliamentary speech) and Earnings22 (25%, earnings calls). Scores read on 2026-11-28: Scribe v3 1.95%; Voxtral Small Transcribe 3 2.09%; Voxtral Mini Transcribe 3 2.22%; AssemblyAI-STT-3.7 2.51%; Gemini 3.5 Transcribe 2.60%; Gladia Solaria-3 3.23%; GPT Transcribe 3.31%; Speechmatics Enhanced 4.05%; OpenAI Whisper Large v2 (`whisper-1`) 4.06%; Gladia Solaria-1 4.07%; Chirp 3 4.32%; Groq Whisper Large v3 Turbo 4.62%; Speechmatics Melia 4.87%; Deepgram Nova-3 5.18%. The page is rendered by script; the figures were read from the table text in the page source.
- Open ASR Leaderboard paper (arXiv 2510.06961, version 4, 30 March 2026). Average English short-form word error rate: ElevenLabs Scribe v2 5.83%, AssemblyAI Universal 3 Pro 6.21%. Both are the previous generation of those vendors' models, and Deepgram is not in the tables read. It supports the same ordering (ElevenLabs slightly ahead of AssemblyAI) and nothing more.

**Vendor-run (the vendor tested its own model).**

- AssemblyAI: mean 4.7%, median 3.9% word error rate for AssemblyAI-STT-3.7 across seven English sets (updated November 2026). Its own page warns that "Public benchmarks can be misleading due to overfitting and benchmark gaming".
- Deepgram: Nova-3 gives a "54.2% reduction in word error rate (WER) for streaming and 47.4% for batch processing compared to competitors". Another Deepgram page says 53.4% for streaming. No dataset or competitor is named on the pages opened. Deepgram's model table recommends Nova-3 for "noisy, or far-field audio".
- ElevenLabs: Scribe v3 lowers word error rate on FLEURS from 16.94% to 12.38% against Scribe v2. ElevenLabs notes that its method "produces higher figures than the corpus-level WER that is commonly published, so the numbers are not comparable with results computed another way".
- Groq: its table lists 10.3% for `whisper-large-v3` and 12% for the turbo variant, with no dataset named.

## Notes per service

### AssemblyAI (`assemblyai-stt-3-7`)

- **Model.** `assemblyai-stt-3-7` is the current flagship for recorded audio. It becomes the default on 8 December 2026 for accounts now on the Universal 3 models. `universal-2` is the older, cheaper model ($0.15 per hour, 99 languages).
- **Words.** The transcript's `words` array requires `text`, `start`, `end` and `confidence` on every word. `start` and `end` are integer milliseconds. `confidence` is "The confidence score for the transcript of this word", a number from 0 to 1.
- **Is the confidence a probability?** The docs do not say it is calibrated. A guide suggests flagging words below 0.4 or 0.5. Whether a score of 0.9 means "right nine times in ten" would have to be measured on the owner's audio.
- **Long files.** "The maximum file size that can be submitted to the `/v2/transcript` endpoint for transcription is 5GB, and the maximum duration is 10 hours." A local file sent to `/v2/upload` can be 2.2 GB. Otherwise the request carries `audio_url`, "The URL of the audio or video file to transcribe"; a presigned link fits that description.
- **Mode.** Asynchronous: submit, then poll or receive a webhook. The SDK does the polling. A separate synchronous API exists for short audio and was not examined.
- **Formatting.** `punctuate` and `format_text` are both on by default. Paragraphs come from `GET /v2/transcript/{id}/paragraphs`, which "will attempt to semantically segment your transcript into paragraphs".
- **Privacy.**
  - Training: files may be used for training, after an automated redaction step, unless the account has opted out, has signed a health-data agreement, or uses the EU servers. Opt-out is a dashboard switch, free, for paid plans only, and "forward-looking only".
  - Retention on the asynchronous API: uploaded audio is deleted after 24 to 48 hours; the transcript is deleted after 30 days. A time-to-live setting (paid plans, as low as one hour) or a delete request shortens both.
  - Zero retention is offered for the streaming and synchronous products only.
  - Region: US by default; `api.eu.assemblyai.com` keeps audio and transcripts in the EU.
- **Price.** $0.21 per hour. Extras, per hour: keyterm prompting $0.05, free-text prompting $0.05. The free tier includes up to 185 hours of recorded-audio transcription, but see the training caution in the summary.
- **Languages.** 32 languages with automatic detection and native switching inside a recording. For others, list `universal-2` as a second model.
- **Node.** `npm install assemblyai`; the SDK "runs in Node.js" and handles authentication, polling and retries.
- **Streaming.** Yes, a separate real-time model.

### Deepgram (`nova-3`)

- **Words.** Each entry in `words` has `word`, `start`, `end` (seconds), `confidence` and, with formatting on, `punctuated_word`.
- **Confidence.** "Deepgram's word confidence is a calibrated probability. A confidence of 0.93 means the model estimates a 93% chance the word is correct." The page suggests 0.65 as a starting threshold for flagging likely errors and expects most words to score above 0.90.
- **Long files.** "File size: Maximum 2 GB." No duration limit is stated. A synchronous request fails with a 504 error if processing takes more than 10 minutes. Passing `callback=URL` makes the request asynchronous: Deepgram answers at once with a `request_id` and posts the result later, retrying up to 10 times. The pages opened do not say whether the 10-minute processing limit also applies to callback requests.
- **Input.** Either the audio bytes in the request body or JSON `{"url": "..."}`.
- **Results are not stored.** "Deepgram does not store transcripts, so the API response is the only opportunity to retrieve the transcript."
- **Formatting.** `smart_format=true` applies punctuation and paragraphs, and in English also formats dates, times, amounts and the like. The response then includes a `paragraphs` object with sentences and their times. Smart formatting is included in the price.
- **Privacy.**
  - Default: request audio and transcripts are "Retained to improve our models".
  - With `mip_opt_out=true` on a request: "Deepgram does not store your audio, text, transcripts, or synthesized audio after the response is returned." Request metadata and usage logs, which hold no audio or text, stay retrievable for 90 days.
  - Region: the global endpoint processes in the United States today and carries no residency promise. Regional endpoints exist for the US, EU, Australia and India. Full in-region handling needs both a regional endpoint and the opt-out.
  - The pricing page does not say whether opting out changes the rate.
- **Price.** $0.0043 per minute pre-recorded, pay as you go ($0.258 per hour). New accounts get a $200 credit that does not expire.
- **Languages.** `language=multi` transcribes mixed-language audio across 55 languages and tags each word with its language. `detect_language=true` picks one dominant language for the file.
- **Node.** `npm install @deepgram/sdk`; the call is `deepgram.listen.v1.media.transcribeUrl(...)`. `mip_opt_out` is a first-class option in the JavaScript SDK.
- **Streaming.** Yes: Nova-3 streaming, and Flux, a model built for live voice agents.

### ElevenLabs (`scribe_v3`)

- **Words.** Each word has `text`, `type` (`word`, `spacing` or `audio_event`), `start`, `end` (seconds) and `logprob`: "The log of the probability with which this word was predicted. Logprobs are in range [-infinity, 0]". `exp(logprob)` turns it into a 0 to 1 probability. Nothing says it is calibrated.
- **Long files.** "Files up to 5 GB in size are supported", up to 15 hours. One synchronous call returns the transcript; `webhook=true` returns early and delivers the result to a webhook configured in the workspace.
- **Input.** Upload the file, or pass `source_url`. The older `cloud_storage_url` parameter (2 GB, presigned links named explicitly) is deprecated. The `source_url` description does not mention presigned links or a size limit.
- **Formatting.** The pages opened do not describe punctuation or paragraphs. The example response text is punctuated ("Hello world!"). `no_verbatim=true` removes filler words and false starts. Paragraph breaks would have to be built in the app.
- **Privacy.** "By default, ElevenLabs retains data". Zero Retention Mode covers the speech-to-text endpoints but "may only be used by enterprise customers". The privacy policy says personal information is used to "research, build, train and improve our AI models", with an opt-out under "Data use" in the account settings. Whether the same terms govern API-only business use was not established. The data residency page returned 403.
- **Price.** $0.20 per hour for Scribe v3, billed per second. Keyterm prompting adds $0.05 per hour. The free plan includes 4.5 hours of batch transcription.
- **Languages.** 90+ languages with automatic detection; `secondary_language_codes` lists other languages expected in the same recording.
- **Node.** `npm install @elevenlabs/elevenlabs-js`.
- **Streaming.** Yes: Scribe v3 Live over WebSocket, $0.22 per hour.

### Google Cloud Speech-to-Text (`chirp_3`)

- **Confidence.** The Chirp 3 page lists "Word-level confidence scores" under features it does not support: "The API returns a value, but it isn't truly a confidence score."
- **Word timestamps.** Supported in `Recognize` and `BatchRecognize`; enabling them "might slightly reduce transcription accuracy".
- **Long files.** `BatchRecognize` is "good for long audio 1 minute to 1 hour in general, but up to 20 minutes with word-level timestamp enabled". The app would still have to split a 90-minute recording. Batch requests "only accept audio as a Cloud Storage URI", so a presigned link to the app's own bucket cannot be used.
- **Formatting.** Automatic punctuation and capitalisation. No paragraph output.
- **Privacy.** "By default, Cloud Speech-to-Text does not log customer audio data or transcripts." For asynchronous requests the transcript is stored for about 5 days and the input audio is not stored. Chirp 3 needs a regional endpoint such as `us` or `eu`. The two privacy pages opened are served under the V1 section of the docs.
- **Price.** The pricing page lists "chirp" among the standard models at $0.016 per minute, and $0.003 per minute for dynamic batch. It does not name `chirp_3` separately, so the rate for Chirp 3 is inferred.
- **Streaming.** Yes (`StreamingRecognize`).

### Speechmatics (`enhanced`)

- **Models.** Enhanced and Standard support confidence scores. The newer multilingual Melia 1 is marked "Not yet" for confidence scores, custom dictionary and several other features.
- **Words.** Each result has `start_time`, `end_time` and `alternatives[].confidence`. The docs' example shows values such as `1` and `0.98`. The meaning of the value is not defined on the page opened.
- **Long files.** A file in the request body must be under 1 GB; larger files are fetched from a URL given in `fetch_data`. No duration limit is stated. All work is done as asynchronous jobs with polling or notifications.
- **Formatting.** Punctuation in every language. Punctuation marks carry an `is_eos` flag for end of sentence. No paragraph output.
- **Privacy.** Strong defaults. Without opting in to the training discount, "Pre-recorded data auto-deletes after 7 days or sooner via the API, and your data is never used to improve our models." Regions: EU1, US1, AU1.
- **Price.** Enhanced $0.75, Standard $0.45, Melia 1 $0.24 per hour. Opting in to model training takes 33% off. $100 in free credits.
- **Node.** A JavaScript batch client is published in the `speechmatics-js-sdk` repository.
- **Streaming.** Yes.

### Gladia (`solaria-3`, `solaria-1`)

- **Words.** `word`, `start`, `end` (seconds) and `confidence`: "Confidence on the transcribed word (1 = 100% confident)".
- **Long files.** "The maximum length of audio that can be transcribed in a single request is currently 135 minutes" and 1000 MB (enterprise: 4 h 15 min). The docs themselves recommend splitting long audio into chunks of about 60 minutes for better results. Asynchronous jobs; pass `audio_url` or upload first.
- **Formatting.** Punctuation, an "enhanced punctuation" option, and semantic sentence segmentation. No paragraph output documented.
- **Privacy.** The pricing page lists, for self-serve plans, "Model training: Opt-in by default (free opt-out anytime)" and "Zero data retention: Not included". Paid accounts keep audio and transcripts for 3 weeks; free accounts for 1 year. Processing region is not stated on the pages opened.
- **Price.** Listed in euros: Solaria-3 €0.16 per hour, Solaria-1 €0.27 per hour. €50 free.
- **Languages.** Solaria-3 covers English, French, German, Spanish and Italian with no language switching. Solaria-1 covers 100+ with switching.
- **Node.** `@gladiaio/sdk`.
- **Streaming.** Yes, on Solaria-1.

### Mistral Voxtral (`voxtral-mini-transcribe-3-0`, `voxtral-small-transcribe-3-0`)

- **Word timestamps were removed.** The migration guide from Voxtral 2 says: "Word timestamps are gone. `timestamp_granularities` accepts `segment` only, and `word` returns a `400` error." The previous model that had them, `voxtral-mini-2602`, "is deprecated since October 31, 2026".
- No per-word confidence is documented.
- Both Voxtral 3 transcription models are labelled "Public Preview".
- They score well on the independent index (2.09% and 2.22%), cost $0.21 to $0.24 per hour, accept a file, a URL or an uploaded file, and are eligible for zero data retention on request. They become interesting again only if word timestamps return.
- **Streaming.** Yes: Voxtral Mini Transcribe Realtime 3.

### Groq-hosted Whisper (`whisper-large-v3`, `whisper-large-v3-turbo`)

- Same response shape as OpenAI's Whisper endpoint. With `timestamp_granularities`, "segment returns full metadata and word returns only word, start, and end timestamps". Confidence (`avg_logprob`) stays per segment, so the gap that prompted this research remains.
- **Limits.** 25 MB attached on the free tier, 100 MB on the developer tier; larger files by a `url` parameter. No maximum duration or URL file size is stated. Requests under 10 seconds are billed as 10 seconds.
- **Privacy.** "By default, Groq does not retain customer data for inference requests", except up to 30 days where needed for reliability and abuse checks. Any customer can switch on zero data retention. Data is held in the United States.
- **Price.** $0.111 per hour (`whisper-large-v3`), $0.04 (`whisper-large-v3-turbo`): the cheapest option here.
- A reasonable low-cost replacement for `whisper-1` if per-word confidence is dropped as a requirement.

### OpenAI (`whisper-1`, `gpt-transcribe`)

- `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe` and `gpt-4o-transcribe-diarize` "are deprecated and will shut down on February 26, 2027". The notice is dated 26 August 2026.
- `gpt-transcribe` ($0.0045 per minute) is the recommended model for recorded audio. The docs give it context prompts, keywords and a list of expected languages. They do not give it word timestamps, `verbose_json` output or log probabilities; the guide warns that "changing only the model ID doesn't preserve every capability".
- Token log probabilities exist only on the deprecated `gpt-4o-transcribe` models, and those have no timestamps.
- File limit is 25 MB for every model: "split the file into chunks of 25 MB or less".
- **Privacy.** For `/v1/audio/transcriptions`: not used for training, no abuse-monitoring retention, eligible for zero data retention.
- **Streaming.** A separate model, `gpt-live-transcribe`, at $0.017 per minute.

### Gemini as a transcriber (`gemini-3.5-transcribe`)

- Google now has a dedicated transcription model in the Gemini API, separate from prompting a general Gemini model with audio.
- **Words.** "Word annotations" with `start_offset` and `end_offset` (strings such as `"0.100s"`). No confidence field appears in the guide.
- **Limit.** "Up to 1 hour per request (up to 30 minutes when speaker diarization or word-level timestamps are enabled)". The app would still split long recordings.
- **Formatting.** The default "verbatim" mode keeps filler words and is required for timestamps. "Smart" mode writes paragraphs and cleans up grammar but "is incompatible with `timestamp_granularities`".
- **Privacy.** The pricing table's row "Used to improve our products" says Yes for the free tier and No for the paid tier.
- **Price.** About $0.30 per hour by Google's own blended estimate.
- Prompting a general Gemini model for a transcript (the older approach) gives timestamps only as text the model writes, in `MM:SS` form per segment, with no confidence. It is not suitable for requirements 1 and 2.
- **Streaming.** Yes: `gemini-3.5-transcribe-live`.

## How the benchmark could be run (suggestion, not done)

Pick 10 to 15 real recordings that cover the range: a 10-second note, a few 5 to 15 minute walks with wind or traffic, and one recording over 90 minutes. Correct a transcript by hand for a few minutes of each. Send the same files to AssemblyAI and Deepgram (and ElevenLabs if wanted), with the training opt-outs described above. Compare:

- word error rate against the hand-corrected text;
- whether low-confidence words are in fact the wrong ones (this is what the confidence value is for);
- paragraph quality on the long recording;
- whether the 90-minute file goes through in one request.

Total audio would be a few hours, so the cost is under $2 per service at list price and is likely covered by each vendor's free credit.

## Not verified

- **Accuracy on the app's kind of audio.** No source measures noisy, casual, single-speaker speech recorded while walking. All accuracy statements rest on other kinds of audio.
- **AssemblyAI confidence calibration.** The docs give a 0 to 1 "confidence score" and do not say it is a calibrated probability.
- **AssemblyAI and presigned links.** The API reference says only "The URL of the audio or video file to transcribe". The index lists a guide for transcribing from S3, which was not opened.
- **AssemblyAI EU endpoint and free accounts.** The docs say files are not used for training when "utilizing our European servers", and separately that free users cannot opt out. Whether a free account on the EU endpoint is excluded from training is not stated.
- **AssemblyAI terms of service, privacy policy and trust centre** were not opened (the docs pages that summarise them were).
- **Deepgram price with opt-out.** The pricing page does not mention `mip_opt_out`, so whether opting out changes the rate is unknown.
- **Deepgram callback and the 10-minute processing limit.** Not stated whether the limit applies to asynchronous callback requests, nor how long a 90-minute file takes to process.
- **Deepgram accuracy claim.** The model pages give two different streaming figures (54.2% and 53.4%) and name no dataset or competitor.
- **ElevenLabs data residency.** `https://elevenlabs.io/docs/eleven-api/resources/data-residency.md` returned 403 ("User is not logged in"); the processing region for speech to text is unknown.
- **ElevenLabs terms for API use.** The consumer privacy policy was opened; the business or API terms and data processing addendum were not. Whether training on customer audio applies to API traffic, and the exact retention period, are not established.
- **ElevenLabs `source_url`.** No size limit and no statement about presigned links for the non-deprecated parameter. Punctuation and paragraph behaviour are not described on the pages opened.
- **Google Chirp 3 price.** The pricing page names "chirp" but not `chirp_3`. Whether Chirp 3 can use the $0.003 dynamic batch rate is not stated.
- **Google privacy pages** opened are under the V1 section of the docs; no V2-specific data page was found. The Node client library was not checked. The word-confidence page was fetched but not read.
- **Speechmatics.** Maximum audio duration is not stated. The definition and range of the word `confidence` value, and the unit of `start_time`, were not read from a definition (the example shows values up to 1).
- **Gladia.** Processing region and whether `audio_url` accepts presigned links are not stated on the pages opened. The vendor's benchmark page was not opened.
- **Mistral.** `help.mistral.ai` (the training opt-out article) is outside this session's allowed network and was not opened, so the default training policy is unknown. `mistral.ai/pricing` opened but shows no Voxtral prices in its static text; the prices come from the model pages in the docs. The maximum audio length was not found.
- **Groq.** `groq.com/pricing` is outside this session's allowed network; prices come from the docs table. Streaming speech to text, the maximum file size by URL, and the dataset behind the stated word error rates are not documented on the page opened. Artificial Analysis lists only the turbo variant on Groq.
- **OpenAI `gpt-transcribe`.** The absence of word timestamps is inferred: the guide says word timestamps need `whisper-1`, and the API reference describes `timestamp_granularities` and `verbose_json` without naming which models accept them. It was not tested. Punctuation behaviour of `whisper-1` and `gpt-transcribe` is not described on the pages opened.
- **Gemini.** The Gemini API terms page rendered no text when fetched; the training statement comes from the pricing table. The Node package name was not confirmed.
- **Artificial Analysis figures** were read from the page source of a script-rendered page on one day. Rankings there change often.
- **Open ASR Leaderboard.** Only the paper was opened; the live leaderboard on Hugging Face was not (outside the allowed network), so newer models are missing.
- **Other candidates not researched.** The independent index lists services outside the handoff's list that score well, among them Microsoft MAI-Transcribe-2 (2.04%), Grok Voice Transcribe 2.0 (2.29%), Soniox v5 (3.81%) and Zoom Scribe (2.06%). Their docs were not opened.
- **Nothing was run.** No request was made to any transcription API, so response shapes come from documentation only.

## Sources

Every URL below was opened on 2026-11-28. Vendor docs were read in their Markdown or `llms.txt` form where one exists. "Index" marks pages used only to find other pages.

**Deepgram**

- https://deepgram.com/pricing
- https://developers.deepgram.com/llms.txt (index)
- https://developers.deepgram.com/docs/pre-recorded-audio.md
- https://developers.deepgram.com/docs/confidence.md
- https://developers.deepgram.com/docs/paragraphs.md
- https://developers.deepgram.com/docs/smart-format.md
- https://developers.deepgram.com/docs/punctuation.md
- https://developers.deepgram.com/docs/callback.md
- https://developers.deepgram.com/docs/language-detection.md
- https://developers.deepgram.com/docs/multilingual-code-switching.md
- https://developers.deepgram.com/docs/model.md
- https://developers.deepgram.com/docs/models-languages-overview.md
- https://developers.deepgram.com/docs/the-deepgram-model-improvement-partnership-program.md
- https://developers.deepgram.com/trust-security/your-data.md
- https://developers.deepgram.com/reference/api-rate-limits.md
- https://developers.deepgram.com/docs/stt-pre-recorded-feature-overview.md
- Fetched but not relied on: https://developers.deepgram.com/reference/regional-endpoints.md, https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded.md, https://developers.deepgram.com/trust-security/data-privacy-compliance.md, https://developers.deepgram.com/docs/supported-audio-formats.md, https://developers.deepgram.com/docs/working-with-concurrency-rate-limits.md

**AssemblyAI**

- https://www.assemblyai.com/pricing
- https://www.assemblyai.com/docs/llms.txt (index)
- https://www.assemblyai.com/docs/getting-started/models.md
- https://www.assemblyai.com/docs/getting-started/sdks.md
- https://www.assemblyai.com/docs/faq.md (index)
- https://www.assemblyai.com/docs/faq/are-there-any-limits-on-file-size-or-file-duration-for-files-submitted-to-the-api.md
- https://www.assemblyai.com/docs/faq/how-to-opt-out-of-data-sharing-for-our-model-improvement-program.md
- https://www.assemblyai.com/docs/data-retention-and-model-training.md
- https://www.assemblyai.com/docs/data-controls.md
- https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/get.md
- https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/submit.md
- https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/transcripts/get-paragraphs.md
- https://www.assemblyai.com/docs/pre-recorded-audio/guides/detecting-low-confidence-words.md
- https://www.assemblyai.com/docs/pre-recorded-audio/formatting.md
- https://www.assemblyai.com/docs/pre-recorded-audio/assemblyai-stt-3-7-migration-guide.md
- https://www.assemblyai.com/docs/pre-recorded-audio/select-the-region.md
- https://www.assemblyai.com/docs/pre-recorded-audio/code-switching.md
- https://www.assemblyai.com/docs/pre-recorded-audio/benchmarks.md
- Fetched but not relied on: https://www.assemblyai.com/docs/pre-recorded-audio/select-the-speech-model.md, https://www.assemblyai.com/docs/pre-recorded-audio/language-detection.md, https://www.assemblyai.com/docs/pre-recorded-audio/rate-limits.md, https://www.assemblyai.com/docs/pre-recorded-audio/getting-started/transcribe-an-audio-file.md, https://www.assemblyai.com/docs/pre-recorded-audio/api-reference/files/upload.md

**ElevenLabs**

- https://elevenlabs.io/pricing/api
- https://elevenlabs.io/docs/llms.txt, https://elevenlabs.io/docs/eleven-api/llms.txt, https://elevenlabs.io/docs/api-reference/speech-to-text/llms.txt, https://elevenlabs.io/docs/help-center/llms.txt (indexes)
- https://elevenlabs.io/docs/overview/models.md
- https://elevenlabs.io/docs/overview/capabilities/speech-to-text.md
- https://elevenlabs.io/docs/api-reference/speech-to-text/convert.md
- https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode.md
- https://elevenlabs.io/docs/eleven-api/guides/cookbooks/speech-to-text.md
- https://elevenlabs.io/privacy-policy
- Fetched but not relied on: https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/batch/webhooks.md, https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/batch/number-and-language-options.md
- Could not be opened (403): https://elevenlabs.io/docs/eleven-api/resources/data-residency.md

**Google Cloud Speech-to-Text**

- https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3
- https://cloud.google.com/speech-to-text/pricing
- https://docs.cloud.google.com/speech-to-text/docs/quotas
- https://docs.cloud.google.com/speech-to-text/docs/data-logging (served from `/docs/v1/data-logging`)
- https://cloud.google.com/speech-to-text/docs/data-usage-faq (served from `docs.cloud.google.com/speech-to-text/docs/v1/data-usage-faq`)
- Fetched but not read: https://docs.cloud.google.com/speech-to-text/docs/word-confidence

**Speechmatics**

- https://www.speechmatics.com/pricing.md
- https://docs.speechmatics.com/llms.txt (index)
- https://docs.speechmatics.com/speech-to-text/models.md
- https://docs.speechmatics.com/speech-to-text/batch/limits.md
- https://docs.speechmatics.com/speech-to-text/batch/input.md
- https://docs.speechmatics.com/speech-to-text/batch/output.md
- https://docs.speechmatics.com/speech-to-text/formatting.md
- https://docs.speechmatics.com/administration/regions.md
- https://docs.speechmatics.com/administration/security-and-compliance.md
- https://docs.speechmatics.com/integrations-and-sdks/sdks.md
- Fetched but not relied on: https://docs.speechmatics.com/speech-to-text/batch/quickstart.md, https://docs.speechmatics.com/speech-to-text/languages.md

**Gladia**

- https://www.gladia.io/pricing.md (page says "Last updated: 2026-11-03")
- https://docs.gladia.io/llms.txt (index)
- https://docs.gladia.io/chapters/introduction/models.md
- https://docs.gladia.io/chapters/limits-and-specifications/supported-formats.md
- https://docs.gladia.io/chapters/limits-and-specifications/data-retention.md
- https://docs.gladia.io/chapters/audio-intelligence/sentences.md
- https://docs.gladia.io/chapters/pre-recorded-stt/quickstart.md
- https://docs.gladia.io/api-reference/v2/pre-recorded/get.md
- Fetched but not relied on: https://docs.gladia.io/chapters/language/code-switching.md, https://docs.gladia.io/chapters/how-to-use-gladia/sdk.md

**Mistral**

- https://docs.mistral.ai/llms.txt (index)
- https://docs.mistral.ai/llms/studio/audio/speech-to-text/llms.txt
- https://docs.mistral.ai/llms/studio/audio/specs-and-limits/limits/llms.txt
- https://docs.mistral.ai/llms/studio/audio/migrate-from-voxtral-2/llms.txt
- https://docs.mistral.ai/llms/studio/audio/speech-to-text/transcribe-files/llms.txt
- https://docs.mistral.ai/llms/admin/monitor-comply/zero-data-retention/llms.txt
- https://docs.mistral.ai/models/voxtral-mini-transcribe-3-0
- https://docs.mistral.ai/models/voxtral-small-transcribe-3-0
- https://docs.mistral.ai/models/voxtral-mini-transcribe-26-02
- https://mistral.ai/pricing (no Voxtral prices in the static text)
- Fetched but not relied on: https://docs.mistral.ai/llms/studio/audio/specs-and-limits/languages/llms.txt, https://docs.mistral.ai/llms/api/endpoint/audio/transcriptions/llms.txt, https://docs.mistral.ai/llms/inference/pricing/llms.txt (headings only, no prices)
- Could not be opened: https://docs.mistral.ai/llms/models/voxtral-mini-transcribe-3-0/llms.txt (404; the HTML model page was used instead); https://help.mistral.ai/en/articles/455207-can-i-opt-out-of-my-input-or-output-data-being-used-for-training (host not allowed in this session)

**Groq**

- https://console.groq.com/docs/speech-to-text.md
- https://console.groq.com/docs/your-data.md
- Fetched but not relied on: https://console.groq.com/docs/models.md
- Could not be opened: https://groq.com/pricing (host not allowed in this session)

**OpenAI**

- https://developers.openai.com/api/docs/guides/transcription.md
- https://developers.openai.com/api/docs/guides/speech-to-text.md
- https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create/index.md
- https://developers.openai.com/api/docs/models/gpt-transcribe.md
- https://developers.openai.com/api/docs/pricing.md
- https://developers.openai.com/api/docs/deprecations.md
- https://developers.openai.com/api/docs/guides/your-data.md

**Gemini API**

- https://ai.google.dev/gemini-api/docs/pricing.md.txt (served from https://aistudio.google.com/docs/pricing.md)
- https://ai.google.dev/gemini-api/docs/audio.md.txt (served from https://aistudio.google.com/docs/audio.md)
- https://aistudio.google.com/docs/models/gemini-3.5-transcribe.md
- https://aistudio.google.com/docs/transcribe.md
- Opened but rendered no text: https://ai.google.dev/gemini-api/terms (served from https://aistudio.google.com/docs/terms)

**Independent benchmarks**

- https://artificialanalysis.ai/speech-to-text (served from `/speech-to-text/non-streaming`)
- https://arxiv.org/abs/2510.06961 and https://arxiv.org/html/2510.06961 (Open ASR Leaderboard paper, version 4, 30 March 2026)

**How pages were found and opened.** Web search was used only to find page addresses. Pages were then downloaded directly and read from the saved text. Hosts outside this session's allowed network list could not be opened; those cases are listed above.
