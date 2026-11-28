# The ingestion pipeline. The spec has seven passes per entry; phase 1 runs the
# three that capture needs. Each pass saves its full input, output and rule
# version as a pipeline run.
#
#   1 normalize  transcribe audio and video, read handwriting, keep typed text
#   2 segment    split the transcript into moments
#   5 connect    store an embedding for each moment (links arrive in phase 2)
#
# Later phases add: 3 extract, 4 resolve, 6 reflect, 7 propose.
module Pipeline
  PASSES = %w[normalize segment connect].freeze
end
