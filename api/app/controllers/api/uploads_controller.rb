module Api
  # Step one of saving a file: the client asks where to put it, then sends the
  # bytes straight to storage. The entry is created from the finished upload.
  class UploadsController < BaseController
    MAX_BYTES = 4.gigabytes
    ALLOWED = %r{\A(audio|video|image)/}

    def create
      blob_params = params.require(:blob).permit(:filename, :byte_size, :checksum, :content_type)
      content_type = blob_params[:content_type].to_s.split(";").first.to_s.strip

      unless content_type.match?(ALLOWED)
        return render_error "unsupported", "Only audio, video and image files can be added.", status: :unprocessable_entity
      end
      if blob_params[:byte_size].to_i > MAX_BYTES || blob_params[:byte_size].to_i <= 0
        return render_error "too_large", "That file is empty or larger than 4 GB.", status: :unprocessable_entity
      end

      blob = ActiveStorage::Blob.create_before_direct_upload!(
        filename: blob_params.require(:filename), byte_size: blob_params[:byte_size].to_i,
        checksum: blob_params.require(:checksum), content_type: content_type
      )
      render json: {
        signed_id: blob.signed_id,
        direct_upload: { url: blob.service_url_for_direct_upload, headers: blob.service_headers_for_direct_upload }
      }, status: :created
    end
  end
end
