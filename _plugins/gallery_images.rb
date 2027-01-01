module Jekyll
  # What the gallery layout draws, one entry per example, so the template only
  # has to escape and print.
  class GalleryImagesGenerator < Generator
    safe true
    priority :low

    def generate(site)
      site.pages.each do |page|
        next unless page.data['layout'] == 'gallery'

        product = Jekyll::Records.find(site, File.dirname(page.relative_path))
        next unless product

        page.data['gallery_images'] = product.screenshots.map { |shot| view(product, shot) }
      end
    end

    private

    def view(product, shot)
      kind = shot.image? ? 'screenshot' : 'screen recording'
      shot.to_data.merge(
        'src' => "/#{product.path}/#{shot.file}".gsub(/[%#?]/) { |c| format('%%%02X', c.ord) },
        # Drives the filter chips and the card geometry in style.scss.
        'classes' => [product.platform.downcase, shot.form_factor].compact.join(' '),
        'alt' => shot.title || "#{product.name} #{kind}"
      )
    end
  end
end
