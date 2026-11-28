# Real media made on the spot with ffmpeg, so the media code path is exercised.
module MediaFiles
  DIR = Rails.root.join("tmp/test-media")

  module_function

  def tone(seconds: 2)
    make("tone-#{seconds}.m4a") do |path|
      %W[ffmpeg -v error -y -f lavfi -i sine=frequency=440:duration=#{seconds} -c:a aac #{path}]
    end
  end

  def video(seconds: 2)
    make("clip-#{seconds}.mp4") do |path|
      %W[ffmpeg -v error -y -f lavfi -i testsrc=size=160x120:rate=10:duration=#{seconds}
         -f lavfi -i sine=frequency=330:duration=#{seconds} -c:v mpeg4 -c:a aac -shortest #{path}]
    end
  end

  def silent_video
    make("silent.mp4") { |path| %W[ffmpeg -v error -y -f lavfi -i testsrc=size=160x120:rate=10:duration=1 -c:v mpeg4 #{path}] }
  end

  def page
    make("page.png") { |path| %W[ffmpeg -v error -y -f lavfi -i color=c=white:s=3000x2000 -frames:v 1 #{path}] }
  end

  def make(name)
    FileUtils.mkdir_p(DIR)
    path = DIR.join(name).to_s
    system(*yield(path), exception: true) unless File.exist?(path)
    path
  end
end
