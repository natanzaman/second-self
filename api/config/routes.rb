Rails.application.routes.draw do
  get "up" => "rails/health#show", as: :rails_health_check

  namespace :api, defaults: { format: :json } do
    resource :session, only: %i[show create destroy]
    resource :setup, only: :create do
      post :confirm
    end

    resources :uploads, only: :create
    resources :entries, only: %i[index show create update] do
      member do
        post :archive
        post :unarchive
        post :reprocess
        get :runs
      end
      resources :inputs, only: :create
    end
    resources :inputs, only: [] do
      member do
        get :media
        get :transcripts
        patch :transcript, action: :correct
        post "transcript/confirm", action: :confirm
      end
    end

    resource :search, only: :show
    resource :export, only: :show
    resource :status, only: :show
  end

  # Local disk storage only: both endpoints require a signed, expiring token.
  # With S3-compatible storage the browser talks to the bucket directly instead.
  get "/rails/active_storage/disk/:encoded_key/*filename", to: "active_storage/disk#show", as: :rails_disk_service
  put "/rails/active_storage/disk/:encoded_token", to: "active_storage/disk#update", as: :update_rails_disk_service

  # The installable web app is served from public/. Any other path is one of its screens.
  get "*path", to: "web#show", constraints: ->(request) { !request.path.start_with?("/api/", "/rails/") && File.extname(request.path).empty? }
  root to: "web#show"
end
