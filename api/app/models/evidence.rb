# One reason a core memory stands: a moment, the quote, and why it counts.
class Evidence < ApplicationRecord
  self.table_name = "evidence"

  belongs_to :core_memory
  belongs_to :moment
end
