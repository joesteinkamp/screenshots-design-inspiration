require 'json'
require 'yaml'
require 'date'

# One record per product: `<Platform>/<Product>/gallery.json`.
#
# Every Ruby reader goes through this module, so a hand edit to one record shows
# up in the gallery, search, tag pages and both API files, and each record is
# read once per build. scripts/lib/records.mjs is the Node side that writes them.
#
# The folder is the source of truth for *which* examples exist (that is what
# Jekyll publishes); the record only describes them. So a file the record does
# not mention still shows, and an entry whose file is gone is dropped.
module Jekyll
  module Records
    FILE = 'gallery.json'.freeze
    IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'].freeze
    VIDEO_EXTENSIONS = ['.mp4'].freeze
    EXAMPLE_EXTENSIONS = (IMAGE_EXTENSIONS + VIDEO_EXTENSIONS).freeze
    ID_PATTERN = /\A[0-9a-hjkmnp-tv-z]{8}\z/
    FORM_FACTORS = ['tablet', 'foldable'].freeze

    Screenshot = Struct.new(:id, :file, :title, :description, :tags, :form_factor, :type, keyword_init: true) do
      def image?
        type == 'image'
      end

      # String keys for Liquid; absent values are omitted rather than blank.
      def to_data
        {
          'id' => id,
          'file' => file,
          'title' => title,
          'description' => description,
          'tags' => tags,
          'form_factor' => form_factor,
          'type' => type,
        }.reject { |_, value| value.nil? }
      end
    end

    Product = Struct.new(:platform, :folder, :name, :category, :styles, :tags, :screenshots, :page, keyword_init: true) do
      def path
        "#{platform}/#{folder}"
      end

      def gallery_url
        "/#{path}/"
      end

      # A folder without index.html renders no page, so nothing may link to it.
      def page?
        page
      end

      def images
        screenshots.select(&:image?)
      end

      # The single freeform list the old frontmatter had.
      def all_tags
        ([category] + styles + tags).compact.uniq
      end

      def image_tags
        screenshots.each_with_object({}) { |s, out| out[s.file] = s.tags unless s.tags.empty? }
      end

      def files_with_form_factor(factor)
        screenshots.select { |s| s.form_factor == factor }.map(&:file)
      end
    end

    class << self
      def all(site)
        index(site).values
      end

      def find(site, path)
        index(site)[path]
      end

      def reset
        @index = nil
      end

      private

      def index(site)
        @index ||= load_all(site)
      end

      def load_all(site)
        Jekyll::Platforms.for(site).each_with_object({}) do |platform, out|
          root = File.join(site.source, platform)
          next unless File.directory?(root)

          # Explicit encoding: with LANG unset Ruby would tag names US-ASCII,
          # and the U+202F filenames would then fail to match or serialise.
          Dir.children(root, encoding: 'UTF-8').sort.each do |folder|
            dir = File.join(root, folder)
            next if folder.start_with?('.') || !File.directory?(dir)

            out["#{platform}/#{folder}"] = load_product(site, platform, folder, dir)
          end
        end
      end

      def load_product(site, platform, folder, dir)
        rel = "#{platform}/#{folder}"
        files = Dir.children(dir, encoding: 'UTF-8').select do |name|
          !name.start_with?('.') &&
            EXAMPLE_EXTENSIONS.include?(File.extname(name).downcase) &&
            File.file?(File.join(dir, name))
        end.sort

        record_path = File.join(dir, FILE)
        recorded = File.exist?(record_path)
        data = recorded ? read_record(site, record_path, "#{rel}/#{FILE}") : legacy_data(site, dir, rel)
        # Unreadable record: still publish the screenshots, with nothing said about them.
        readable = !data.nil?
        data ||= {}

        entries = entries_by_file(site, data['screenshots'], "#{rel}/#{FILE}")
        unrecorded = []
        screenshots = files.map do |file|
          entry = entries.delete(nfc(file))
          unrecorded << file unless entry
          screenshot(file, entry || {})
        end
        drop_bad_ids(site, screenshots, "#{rel}/#{FILE}")

        if recorded && readable
          report_drift(site, "#{rel}/#{FILE}", entries.values.map { |e| e['file'] }, unrecorded)
        end

        Product.new(
          platform: platform,
          folder: folder,
          name: text(data['name']) || folder,
          category: text(data['category']),
          styles: list(data['styles']),
          tags: list(data['tags']),
          screenshots: screenshots,
          page: File.file?(File.join(dir, 'index.html'))
        )
      end

      def read_record(site, path, rel)
        raw = File.read(path, encoding: 'UTF-8')
        raise 'not valid UTF-8' unless raw.valid_encoding?

        data = JSON.parse(raw)
        raise 'top level must be an object' unless data.is_a?(Hash)

        ['styles', 'tags', 'screenshots'].each do |key|
          next if data[key].nil? || data[key].is_a?(Array)

          warn(site, rel, 'record-bad-field', "\"#{key}\" must be a list; ignored.")
        end
        data
      rescue StandardError => e
        warn(site, rel, 'record-unreadable',
             "#{FILE} is unreadable (#{e.class.name}): #{e.message.to_s[0, 300]}. Rendered without its details.")
        nil
      end

      # Products not migrated yet: the old frontmatter, reshaped like a record.
      def legacy_data(site, dir, rel)
        front = legacy_frontmatter(site, File.join(dir, 'index.html'), "#{rel}/index.html")

        image_tags = front['image_tags'].is_a?(Hash) ? front['image_tags'] : {}
        image_tags = legacy_tags_json(File.join(dir, 'tags.json')) if image_tags.empty?

        entries = Hash.new { |h, file| h[file] = { 'file' => file } }
        image_tags.each { |file, tags| entries[file.to_s]['tags'] = tags if tags.is_a?(Array) }
        FORM_FACTORS.each do |factor|
          Array(front["#{factor}_images"]).each { |file| entries[file.to_s]['form_factor'] = factor }
        end

        {
          'name' => front['gallery-directory'],
          'tags' => Array(front['tags']),
          'screenshots' => entries.values,
        }
      end

      def legacy_frontmatter(site, path, rel)
        return {} unless File.file?(path)

        match = File.read(path, encoding: 'UTF-8').match(/\A---\s*\n(.*?\n?)^---\s*$/m)
        parsed = match && YAML.safe_load(match[1], permitted_classes: [Date])
        parsed.is_a?(Hash) ? parsed : {}
      rescue StandardError => e
        warn(site, rel, 'frontmatter-unreadable', "Frontmatter unparseable: #{e.message.to_s[0, 300]}")
        {}
      end

      def legacy_tags_json(path)
        return {} unless File.file?(path)

        parsed = JSON.parse(File.read(path, encoding: 'UTF-8'))
        parsed.is_a?(Hash) ? parsed : {}
      rescue StandardError
        {}
      end

      def entries_by_file(site, raw, rel)
        Array(raw.is_a?(Array) ? raw : nil).each_with_object({}) do |entry, out|
          unless entry.is_a?(Hash) && entry['file'].is_a?(String)
            warn(site, rel, 'record-bad-entry', 'A screenshot entry has no "file" name; ignored.')
            next
          end
          out[nfc(entry['file'])] = entry
        end
      end

      def screenshot(file, entry)
        factor = entry['form_factor']
        Screenshot.new(
          id: text(entry['id']),
          # The name on disk, because that is the URL Jekyll publishes.
          file: file,
          title: text(entry['title']),
          description: text(entry['description']),
          tags: list(entry['tags']),
          form_factor: FORM_FACTORS.include?(factor) ? factor : nil,
          type: VIDEO_EXTENSIONS.include?(File.extname(file).downcase) ? 'video' : 'image'
        )
      end

      # Ids become HTML ids and permanent links, so a malformed or repeated one
      # is withheld rather than published pointing somewhere ambiguous.
      def drop_bad_ids(site, screenshots, rel)
        seen = {}
        screenshots.each do |shot|
          next unless shot.id

          if shot.id !~ ID_PATTERN || seen[shot.id]
            warn(site, rel, 'record-bad-id', "#{shot.file}: id #{shot.id.inspect} is malformed or repeated.")
            shot.id = nil
          else
            seen[shot.id] = true
          end
        end
      end

      def report_drift(site, rel, missing, unrecorded)
        unless missing.empty?
          warn(site, rel, 'record-missing-file',
               "#{missing.size} recorded file(s) not found, e.g. #{missing.first}. Run scripts/sync-records.mjs.")
        end
        return if unrecorded.empty?

        warn(site, rel, 'record-unlisted-file',
             "#{unrecorded.size} file(s) not in the record, e.g. #{unrecorded.first}. Run scripts/sync-records.mjs.")
      end

      def warn(site, file, rule, message)
        Jekyll.logger.warn('Records:', "#{file} → #{message}")
        Jekyll::SafeFrontmatter.append_warning(site, { 'file' => file, 'rule' => rule, 'message' => message })
      end

      def nfc(name)
        name.unicode_normalize(:nfc)
      rescue ArgumentError, Encoding::CompatibilityError
        name
      end

      # A non-blank string, or nil. Hand edits can leave any JSON type behind.
      def text(value)
        return nil unless value.is_a?(String) || value.is_a?(Numeric)

        string = value.to_s.strip
        string.empty? ? nil : string
      end

      def list(value)
        Array(value.is_a?(Array) ? value : nil).map { |item| text(item) }.compact.uniq
      end
    end
  end

  # Hydrates gallery pages before any other generator runs, so every later
  # reader of page.data (search, layouts) sees the record and nothing else.
  class RecordsGenerator < Generator
    safe true
    priority :high

    def generate(site)
      site.pages.each do |page|
        next unless page.data['layout'] == 'gallery'

        product = Jekyll::Records.find(site, File.dirname(page.relative_path))
        next unless product

        page.data.merge!(
          'gallery-directory' => product.name,
          'category' => product.category,
          'styles' => product.styles,
          'tags' => product.tags,
          'image_tags' => product.image_tags,
          'tablet_images' => product.files_with_form_factor('tablet'),
          'foldable_images' => product.files_with_form_factor('foldable'),
          'screenshots' => product.screenshots.map(&:to_data)
        )
      end
    end
  end
end

# `jekyll serve` rebuilds in the same process; drop the previous build's records.
Jekyll::Hooks.register :site, :after_reset do |_site|
  Jekyll::Records.reset
end
