import { Refused } from './frontmatter.ts';

const KB = 1024;
const MB = 1024 * KB;
/** Seven times the longest of some 7,000 files in public plugins. */
const MAX_FILE = 2 * MB;
/** Seven times the longest frontmatter there. */
const MAX_YAML = 64 * KB;
/** Four and seven times what the largest public plugin has, with 3,805 skills. */
const MAX_FILES = 128 * MB;
const MAX_YAMLS = 16 * MB;

/**
 * How much of one plugin the bridge goes through. A single text far beyond any real one could end opencode
 * for want of memory, which no `catch` helps against. The totals only keep the memory for all of them bounded:
 * a hostile plugin below them can still take many seconds. The user enabled it, and it can run code anyway.
 *
 * What is refused could hold a limit, a name or a guard. So once anything is, nothing of the plugin loads.
 */
export class Budget {
    /** The first file that was refused, and why. */
    refused: string | undefined;
    /** How often something was. */
    refusals = 0;
    private files = MAX_FILES;
    private yamls = MAX_YAMLS;

    refuse(file: string, why: string): void {
        this.refusals++;
        this.refused ??= `nothing of it is loaded, since ${file} ${why}`;
    }

    /** Whether a file of this size may still be read. */
    allowsFile(file: string, size: number): boolean {
        if (size > MAX_FILE) this.refuse(file, 'is over 2 MB');
        else if (size > this.files)
            this.refuse(file, 'brings its files over 128 MB in all');
        else {
            this.files -= size;
            return true;
        }
        return false;
    }

    /** Reads the YAML of a file. Undefined when that is refused. */
    readYaml<Value>(
        file: string,
        yaml: string,
        read: () => Value,
    ): Value | undefined {
        if (yaml.length > MAX_YAML)
            this.refuse(file, 'has over 64 KB of frontmatter or YAML');
        else if (yaml.length > this.yamls)
            this.refuse(file, 'brings its frontmatter over 16 MB in all');
        else {
            this.yamls -= yaml.length;
            try {
                return read();
            } catch (error) {
                if (!(error instanceof Refused)) throw error;
                this.refuse(file, error.message);
            }
        }
        return undefined;
    }
}
