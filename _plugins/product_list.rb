module Jekyll
  class ProductListGenerator < Generator
    safe true

    def generate(site)
      # A folder without index.html has no page to link to — Jekyll renders
      # nothing for it, so a card here would be a dead link. Dropping screenshots
      # in before writing the frontmatter is a normal in-progress state, so skip
      # quietly rather than fail.
      products = Jekyll::Records.all(site).select(&:page?)

      # `name` is the folder and `category` the platform: the platform nav
      # filters on them and upload.js builds storage paths from them.
      product_folders = products.map do |product|
        images = product.images.map { |shot| "#{product.path}/#{shot.file}" }
        {
          "name" => product.folder,
          "category" => product.platform,
          "path" => product.path,
          "images" => images.first(4),
          "total_images" => images.length
        }
      end

      # Sort alphabetically, with category breaking name ties so the order
      # doesn't depend on the order `platforms:` lists them (sort_by isn't
      # stable, and some products exist on more than one platform).
      product_folders.sort_by! { |item| [item["name"].downcase, item["category"]] }

      # Expose to Liquid
      site.data['product_folders'] = product_folders
    end
  end
end
