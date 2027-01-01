require 'json'
require 'fileutils'
require 'time'

# The two API files, both built from Jekyll::Records.
#
#   api/products.json  the shape MCP versions already installed expect: one
#                      freeform `tags` list and at most IMAGE_LIMIT images per
#                      product (uncapped, the file was truncated for readers).
#   api/library.json   every example with its id, title and description.
#
# Written straight to site.dest in :post_write, not as a PageWithoutAFile: a
# page is rendered through Liquid, which would re-evaluate any `{{ ... }}` or
# `{% ... %}` inside a title or description and corrupt the JSON.
module Jekyll
  module ApiJson
    OUTPUT_DIR = 'api'.freeze
    IMAGE_LIMIT = 10

    class << self
      def write(site)
        started_at = Time.now
        # Platform breaks name ties, so the output order doesn't depend on the
        # order `platforms:` happens to list. Some products exist on more than
        # one platform (Catalant is both Email and Web), and sort_by isn't stable.
        products = Jekyll::Records.all(site).sort_by { |p| [p.name.downcase, p.platform] }
        header = {
          'generated_at' => Time.now.utc.iso8601,
          'base_url' => "#{site.config['url']}#{site.config['baseurl']}",
        }

        FileUtils.mkdir_p(File.join(site.dest, OUTPUT_DIR))
        emit(site, 'products.json', products_index(products, header))
        emit(site, 'library.json', library_index(products, header))

        Jekyll.logger.info(
          'ApiJson:',
          "wrote #{products.size} products to /#{OUTPUT_DIR}/ in #{format('%.2fs', Time.now - started_at)}"
        )
      end

      private

      def emit(site, name, data)
        File.write(File.join(site.dest, OUTPUT_DIR, name), JSON.generate(data), encoding: 'UTF-8')
      end

      def products_index(products, header)
        tag_counts = Hash.new(0)
        screenshot_tag_counts = Hash.new(0)

        entries = products.map do |product|
          # Stills only: installed MCP versions fetch `images` as pictures.
          images = product.images
          image_tags = images.each_with_object({}) { |s, out| out[s.file] = s.tags unless s.tags.empty? }
          tags = product.all_tags
          tags.each { |tag| tag_counts[tag] += 1 }
          image_tags.each_value { |values| values.each { |tag| screenshot_tag_counts[tag] += 1 } }

          entry = {
            'name' => product.name,
            'platform' => product.platform,
            'path' => product.path,
            'tags' => tags,
            'images' => images.first(IMAGE_LIMIT).map { |s| "#{product.path}/#{s.file}" },
            'image_count' => images.size,
            'gallery_url' => product.gallery_url,
          }
          entry['image_tags'] = image_tags unless image_tags.empty?
          ['tablet', 'foldable'].each do |factor|
            files = images.select { |s| s.form_factor == factor }.map(&:file)
            entry["#{factor}_images"] = files unless files.empty?
          end
          entry
        end

        header.merge(
          'products' => entries,
          'tags' => by_count(tag_counts),
          'screenshot_tags' => by_count(screenshot_tag_counts)
        )
      end

      def library_index(products, header)
        categories = Hash.new(0)
        styles = Hash.new(0)
        tags = Hash.new(0)
        screenshot_tags = Hash.new(0)

        entries = products.map do |product|
          categories[product.category] += 1 if product.category
          product.styles.each { |v| styles[v] += 1 }
          product.tags.each { |v| tags[v] += 1 }
          product.screenshots.each { |s| s.tags.each { |v| screenshot_tags[v] += 1 } }

          {
            'name' => product.name,
            'platform' => product.platform,
            'path' => product.path,
            'gallery_url' => product.gallery_url,
            'category' => product.category,
            'styles' => product.styles,
            'tags' => product.tags,
            'screenshots' => product.screenshots.map(&:to_data),
          }
        end

        { 'schema' => 1 }.merge(header).merge(
          'categories' => by_count(categories),
          'styles' => by_count(styles),
          'tags' => by_count(tags),
          'screenshot_tags' => by_count(screenshot_tags),
          'products' => entries
        )
      end

      # Most used first; name breaks ties so identical content builds identically.
      def by_count(counts)
        counts.sort_by { |name, count| [-count, name] }.to_h
      end
    end
  end
end

Jekyll::Hooks.register :site, :post_write do |site|
  Jekyll::ApiJson.write(site)
end
