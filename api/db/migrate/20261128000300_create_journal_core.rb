# The phase 1 schema is already shaped for the memory core: moments, evidence and
# pipeline_runs exist from day one, so later phases add behaviour, not rewrites.
class CreateJournalCore < ActiveRecord::Migration[8.1]
  def change
    enable_extension "vector"

    create_table :users do |t|
      t.string :email, null: false
      t.string :password_digest, null: false
      t.text :otp_secret
      t.datetime :otp_confirmed_at
      t.bigint :otp_last_used_step
      t.jsonb :recovery_code_digests, null: false, default: []
      t.timestamps
      t.index "lower(email)", unique: true, name: "index_users_on_lower_email"
    end

    # Versioned instructions and parameters for each pipeline pass.
    create_table :rulebooks do |t|
      t.string :pass, null: false
      t.integer :version, null: false
      t.text :instructions, null: false
      t.jsonb :params, null: false, default: {}
      t.text :notes
      t.string :checksum, null: false
      t.boolean :active, null: false, default: false
      t.datetime :created_at, null: false
      t.index [ :pass, :version ], unique: true
      t.index :pass, unique: true, where: "active", name: "index_rulebooks_one_active_per_pass"
    end

    # One journal entry, which is one session: started live or imported.
    create_table :entries do |t|
      t.string :kind, null: false                 # text | voice | photo | video (the first input)
      t.string :origin, null: false, default: "live"   # live | imported
      t.date :occurred_on, null: false            # the date the entry is about
      t.datetime :occurred_at                     # the moment it was captured, when known
      t.string :status, null: false, default: "saved"  # saved | processing | ready | failed
      t.text :status_detail
      t.text :preview
      t.string :client_uid                        # idempotency key from the capture outbox
      t.datetime :processed_at
      t.datetime :archived_at
      t.timestamps                                # created_at is the upload date
      t.index [ :occurred_on, :id ], order: { occurred_on: :desc, id: :desc }
      t.index :client_uid, unique: true
      t.index :archived_at
    end

    # A raw input: typed text, or an audio, image or video file. Never rewritten.
    create_table :assets do |t|
      t.references :entry, null: false, foreign_key: true
      t.string :kind, null: false                 # text | audio | image | video
      t.string :role, null: false, default: "original"  # original | addition
      t.integer :position, null: false, default: 0
      t.text :body                                # the text exactly as typed (text assets)
      t.integer :duration_ms
      t.datetime :captured_at
      t.string :status, null: false, default: "stored"  # stored | processing | transcribed | failed
      t.text :status_detail
      t.string :client_uid
      t.timestamps
      t.index [ :entry_id, :position ]
      t.index :client_uid, unique: true
    end

    # Text of one input, versioned: the machine original plus every correction.
    create_table :transcripts do |t|
      t.references :entry, null: false, foreign_key: true
      t.references :asset, null: false, foreign_key: true
      t.integer :version, null: false
      t.string :source, null: false               # typed | machine | user
      t.text :text, null: false
      t.jsonb :segments, null: false, default: [] # [{start_char, end_char, start_ms, end_ms, confidence}]
      t.jsonb :uncertain, null: false, default: [] # [{start_char, end_char, text, reason, confidence}]
      t.datetime :uncertain_reviewed_at
      t.string :language
      t.bigint :pipeline_run_id
      t.boolean :current, null: false, default: true
      t.datetime :created_at, null: false
      t.index [ :asset_id, :version ], unique: true
      t.index :asset_id, unique: true, where: "current", name: "index_transcripts_one_current_per_asset"
    end

    # Each pass on each entry: full input, output, model, cost and rule version.
    create_table :pipeline_runs do |t|
      t.references :entry, null: false, foreign_key: true
      t.references :asset, foreign_key: true
      t.references :rulebook, foreign_key: true
      t.string :pass, null: false
      t.string :rule_version, null: false         # e.g. "segment@1"
      t.string :trigger, null: false, default: "upload"  # upload | addition | correction | rerun
      t.string :status, null: false, default: "running"  # running | succeeded | failed | skipped
      t.string :provider
      t.string :model
      t.jsonb :input, null: false, default: {}
      t.jsonb :output, null: false, default: {}
      t.jsonb :usage, null: false, default: {}
      t.decimal :cost_usd, precision: 12, scale: 6
      t.text :error
      t.datetime :started_at
      t.datetime :finished_at
      t.integer :duration_ms
      t.timestamps
      t.index [ :entry_id, :pass, :created_at ]
    end
    add_foreign_key :transcripts, :pipeline_runs

    # A passage about one thing: the unit everything else points at.
    create_table :moments do |t|
      t.references :entry, null: false, foreign_key: true
      t.references :asset, null: false, foreign_key: true
      t.references :transcript, null: false, foreign_key: true
      t.references :pipeline_run, foreign_key: true
      t.integer :position, null: false
      t.integer :start_char, null: false
      t.integer :end_char, null: false
      t.integer :start_ms
      t.integer :end_ms
      t.text :text, null: false
      t.string :label
      t.column :embedding, :vector           # dimension follows the embedding model
      t.string :embedding_model
      t.boolean :active, null: false, default: true  # superseded moments are kept, not deleted
      t.datetime :superseded_at
      t.virtual :tsv, type: :tsvector, as: "to_tsvector('english', coalesce(text, ''))", stored: true
      t.timestamps
      t.index :tsv, using: :gin
      t.index [ :entry_id, :active, :position ]
      t.index :embedding_model
    end

    # Phase 3 tables, present now so evidence can point at phase 1 moments.
    create_table :core_memories do |t|
      t.text :statement, null: false
      t.string :kind, null: false
      t.integer :level, null: false, default: 1
      t.text :level_reason
      t.string :rule_version
      t.string :life_cycle, null: false, default: "candidate"
      t.string :verdict
      t.date :first_seen_on
      t.date :last_seen_on
      t.timestamps
    end

    create_table :evidence do |t|
      t.references :core_memory, null: false, foreign_key: true
      t.references :moment, null: false, foreign_key: true
      t.string :stance, null: false, default: "supports"  # supports | contradicts
      t.text :quote, null: false
      t.text :note
      t.timestamps
    end
  end
end
