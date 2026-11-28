require "open3"

# The little media work the pipeline needs, done with ffmpeg: pull the audio
# track out of a video, cut long recordings into pieces a speech model accepts,
# and size photos for a vision model. Originals are never touched.
module Media
  class Error < StandardError; end

  CHUNK_SECONDS = 600

  module_function

  def duration_ms(path)
    out, status = Open3.capture2e("ffprobe", "-v", "error", "-show_entries", "format=duration",
                                  "-of", "default=noprint_wrappers=1:nokey=1", path.to_s)
    return nil unless status.success?

    seconds = out.to_s.strip.to_f
    seconds.positive? ? (seconds * 1000).round : nil
  end

  # Mono 16 kHz speech-quality MP3s, each at most `chunk_seconds` long.
  # Yields [{ path:, offset_ms: }, ...] and cleans up afterwards.
  def with_speech_chunks(path, chunk_seconds: CHUNK_SECONDS)
    Dir.mktmpdir("second-self-audio") do |dir|
      run!("ffmpeg", "-nostdin", "-v", "error", "-y", "-i", path.to_s, "-vn", "-ac", "1", "-ar", "16000",
           "-c:a", "libmp3lame", "-b:a", "40k", "-f", "segment", "-segment_time", chunk_seconds.to_s,
           "-reset_timestamps", "1", File.join(dir, "part-%04d.mp3"),
           failure: "This recording has no audio that could be read")
      parts = Dir.glob(File.join(dir, "part-*.mp3")).sort
      raise Error, "This recording has no audio that could be read" if parts.empty?

      offset = 0
      chunks = parts.map do |part|
        chunk = { path: part, offset_ms: offset }
        offset += duration_ms(part) || (chunk_seconds * 1000)
        chunk
      end
      yield chunks
    end
  end

  # A mono AAC copy of the audio, seekable and playable everywhere.
  def with_audio_track(video_path)
    Dir.mktmpdir("second-self-video") do |dir|
      target = File.join(dir, "audio.m4a")
      run!("ffmpeg", "-nostdin", "-v", "error", "-y", "-i", video_path.to_s, "-vn", "-ac", "1",
           "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", target,
           failure: "This recording has no audio track")
      yield target
    end
  end

  # A JPEG no larger than `max_side` on its longest edge, for the vision model.
  def with_model_image(path, max_side: 2200)
    Dir.mktmpdir("second-self-image") do |dir|
      target = File.join(dir, "page.jpg")
      scale = "scale='if(gt(iw,ih),min(#{max_side},iw),-2)':'if(gt(iw,ih),-2,min(#{max_side},ih))'"
      run!("ffmpeg", "-nostdin", "-v", "error", "-y", "-i", path.to_s, "-frames:v", "1", "-vf", scale,
           "-q:v", "3", target, failure: "This image could not be read")
      yield target
    end
  end

  def run!(*command, failure:)
    output, status = Open3.capture2e(*command)
    raise Error, "#{failure}. #{output.to_s.lines.last.to_s.strip}".strip unless status.success?
  end
end
