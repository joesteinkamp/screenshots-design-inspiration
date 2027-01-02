require 'json'

# Safety net against malformed YAML frontmatter in `<Platform>/<Product>/index.html`.
#
# Jekyll logs a YAML error and carries on with no data at all, so a typo in a
# gallery page would publish it without its layout. This gives such a page the
# gallery layout back; Jekyll::Records then hydrates it like any other.
#
# Every rescue is appended to `_build_warnings.json` at the repo root so CI
# and the PR validator can show contributors exactly what went wrong.

module Jekyll
  module SafeFrontmatter
    WARNINGS_FILE = '_build_warnings.json'.freeze

    def self.append_warning(site, warning)
      path = File.join(site.source, WARNINGS_FILE)
      existing = []
      if File.exist?(path)
        begin
          existing = JSON.parse(File.read(path, encoding: 'UTF-8'))
        rescue JSON::ParserError
          existing = []
        end
      end
      existing << warning
      File.write(path, JSON.generate(existing) + "\n")
    end

    # A product page with no data at all: its frontmatter did not parse (or is
    # empty, which cannot render a gallery either). Platform landing pages are
    # one level up and are left alone.
    def self.repair(page)
      segments = page.relative_path.split('/')
      return unless page.data.empty? && segments.size == 3 && segments.last == 'index.html'
      return unless Jekyll::Platforms.from_path(page.site, page.relative_path)

      page.data['layout'] = 'gallery'
      message = 'No usable frontmatter (unparseable or empty). Rendered with the gallery layout.'
      Jekyll.logger.warn('SafeFrontmatter:', "#{page.relative_path} → #{message}")
      append_warning(page.site,
                     { 'file' => page.relative_path, 'rule' => 'jekyll-read-fallback', 'message' => message })
    end
  end
end

Jekyll::Hooks.register :pages, :post_init do |page|
  Jekyll::SafeFrontmatter.repair(page)
end

# Reset the warnings file at the start of each build so stale entries from a
# previous run don't show up in reports.
Jekyll::Hooks.register :site, :after_reset do |site|
  path = File.join(site.source, Jekyll::SafeFrontmatter::WARNINGS_FILE)
  File.write(path, "[]\n")
end
