/** Seven times the longest of 2941 files in public plugins. */
const MAX_FILE = 2 * 1024 * 1024;
/** Seven times the longest frontmatter there. Parsing it is what takes long. */
const MAX_YAML = 64 * 1024;

/**
 * How much of one plugin the bridge goes through. Reading what is far beyond any real plugin could stop
 * opencode for seconds, or end it for want of memory, which no `catch` helps against.
 */
export class Budget {
    private files = 32 * 1024 * 1024;
    private yaml = 512 * 1024;

    /** Whether a file of this size may still be read. */
    allowsFile(size: number): boolean {
        if (size > MAX_FILE || size > this.files) return false;
        this.files -= size;
        return true;
    }

    /** Whether so much frontmatter, or other YAML, may still be parsed. */
    allowsYaml(length: number): boolean {
        if (length > MAX_YAML || length > this.yaml) return false;
        this.yaml -= length;
        return true;
    }
}
