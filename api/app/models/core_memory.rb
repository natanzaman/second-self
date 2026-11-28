# A single statement the system believes about you, standing on evidence.
# The table exists from phase 1; the behaviour arrives with the memory core.
class CoreMemory < ApplicationRecord
  has_many :evidence, class_name: "Evidence", dependent: :restrict_with_exception
end
