require 'json'

module Jekyll
  # Groups for /tags/. Computed here because the Liquid version compared every
  # tag against every page, which is quadratic in a repo this size.
  class TagGroupsGenerator < Generator
    safe true

    GROUPS = [
      ['category', 'Category'],
      ['style', 'Style'],
      ['tag', 'Tags'],
    ].freeze

    def generate(site)
      products = Jekyll::Records.all(site).select(&:page?).sort_by { |p| [p.name.downcase, p.platform] }
      used = {}

      groups = GROUPS.map do |key, label|
        by_name = Hash.new { |h, k| h[k] = [] }
        products.each do |product|
          values(product, key).each do |value|
            by_name[value] << { 'name' => product.name, 'url' => product.gallery_url }
          end
        end

        tags = by_name.keys.sort_by { |name| [name.downcase, name] }.map do |name|
          { 'name' => name, 'products' => by_name[name], 'aliases' => [] }
        end
        { 'key' => key, 'label' => label, 'id' => claim(used, "group-#{key}", key), 'tags' => tags }
      end

      # The first holder of a slug keeps it, so existing #tag-slug links land;
      # a repeat in a later group is prefixed to stay a unique id.
      groups.each do |group|
        group['tags'].each { |tag| tag['id'] = claim(used, slug(tag['name']), group['key']) }
      end
      add_aliases(site, groups, used)

      site.data['tag_groups'] = groups.reject { |group| group['tags'].empty? }
    end

    private

    def values(product, key)
      case key
      when 'category' then [product.category].compact
      when 'style' then product.styles
      else product.tags
      end
    end

    def slug(name)
      result = Jekyll::Utils.slugify(name).to_s
      result.empty? ? 'tag' : result
    end

    def claim(used, wanted, prefix)
      candidate = wanted
      candidate = "#{prefix}-#{wanted}" if used[candidate]
      number = 2
      while used[candidate]
        candidate = "#{prefix}-#{wanted}-#{number}"
        number += 1
      end
      used[candidate] = true
      candidate
    end

    # Old tags merged into a canonical one keep their anchor on its heading.
    def add_aliases(site, groups, used)
      path = File.join(site.source, 'product_tag_map.json')
      return unless File.file?(path)

      map = JSON.parse(File.read(path, encoding: 'UTF-8'))
      map.each do |old, target|
        next unless target.is_a?(Hash)

        group = groups.find { |g| g['key'] == target['to'] }
        tag = group && group['tags'].find { |t| t['name'] == target['tag'] }
        anchor = slug(old.to_s)
        next if tag.nil? || used[anchor]

        used[anchor] = true
        tag['aliases'] << anchor
      end
    rescue StandardError => e
      Jekyll.logger.warn('TagGroups:', "product_tag_map.json ignored: #{e.message.to_s[0, 200]}")
    end
  end
end
