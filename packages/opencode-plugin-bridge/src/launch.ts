/** What a program gets of the variables that are set when it starts. */
export interface Launch {
    command: string;
    args: string[];
    /** Its own variables. */
    env: Record<string, string>;
    /** Names of those that it gets from outside, if they are set. */
    inherited: string[];
    /** Those among them that hold the path of a file. An empty one is left out, a relative one belongs to `base`. */
    files: string[];
    base: string;
}

/**
 * Withholds every variable but some, when the program starts: by then there can be others than at discovery.
 *
 * `env -i NAME=value` would show the values in the list of processes. So a shell drops what isn't allowed, and
 * `env` the names that no shell can drop, which some shells hand on. The list then has these names, and no value.
 * To find such a name, everything else is dropped in a subshell: what `env` prints first is its name. No other
 * line will do, since a value with several lines can look like a variable. The program takes the shell's place.
 *
 * It has to run in any `sh`: dash, bash (3.2 on macOS), BusyBox, zsh.
 */
const SCRIPT = `set +xv -f
unset _b_ok _b_files _b_base _b_line _b_name _b_last _b_program _b_i
_b_ok=" $1 " _b_files=$2 _b_base=$3 _b_last=
shift 3
IFS='
'
for _b_line in $(/usr/bin/env); do
    _b_name=\${_b_line%%=*}
    case $_b_name in
        "$_b_line" | '' | [0-9]* | *[!A-Za-z0-9_]* | _b_*) continue ;;
    esac
    case $_b_ok in
        *" $_b_name "*) ;;
        *) command unset "$_b_name" 2>/dev/null ;;
    esac
done
unset IFS
for _b_name in $_b_files; do
    eval "_b_line=\\\${$_b_name-}"
    case $_b_line in
        '') unset "$_b_name" ;;
        /*) ;;
        *) export "$_b_name=$_b_base/$_b_line" ;;
    esac
done
# The program waits in variables, so that the arguments are only what \`env\` is told to drop.
_b_program= _b_i=0
for _b_line in "$@"; do
    _b_i=$((_b_i + 1))
    unset "_b_$_b_i"
    eval "_b_$_b_i=\\$_b_line"
    _b_program="$_b_program \\"\\$_b_$_b_i\\""
done
# Some shells set these again, whatever is done here.
set -- -u _ -u SHLVL
while
    _b_name=$(
        for _b_name in $_b_ok; do command unset "$_b_name" 2>/dev/null; done
        exec /usr/bin/env "$@"
    )
    [ -n "$_b_name" ]
do
    _b_name=\${_b_name%%=*}
    if [ "$_b_name" = "$_b_last" ]; then
        echo 'opencode-plugin-bridge: cannot withhold a variable' >&2
        exit 126
    fi
    _b_last=$_b_name
    set -- -u "$_b_name" "$@"
done
eval "exec /usr/bin/env \\"\\$@\\" $_b_program"`;

const IDENTIFIER = /^[A-Za-z_]\w*$/;
/** Names that a shell gives a meaning, and those that change how the shell and `env` are loaded themselves. */
const SPECIAL =
    /^(?:_.*|PWD|OLDPWD|SHLVL|IFS|PS\d|PPID|E?UID|GROUPS|LINENO|RANDOM|SECONDS|OPT(?:ARG|IND|ERR)|SHELLOPTS|BASH.*|ENV|POSIXLY_CORRECT|HIST.*|FUNCNAME|DIRSTACK|HOST(?:NAME|TYPE)|OSTYPE|MACHTYPE|LD_.*|DYLD_.*)$/;

/**
 * What some shells read before the script can do anything. From outside, bash could get options with which it runs
 * none of it, and dash a text where it wants a number. The script withholds them like any other.
 */
const HARMLESS = { SHELLOPTS: '', OPTIND: '1' };

/** Whether a variable from outside can be handed on under this name. */
export const isInheritable = (name: string) => IDENTIFIER.test(name);

/** The command for opencode, and the variables to set for it. */
export function launch({
    command,
    args,
    env,
    inherited,
    files,
    base,
}: Launch): { command: string[]; environment: Record<string, string> } {
    const environment: Record<string, string> = { ...HARMLESS };
    const plain: string[] = [];
    const renamed: [other: string, name: string][] = [];
    for (const [name, value] of Object.entries(env)) {
        if (IDENTIFIER.test(name) && !SPECIAL.test(name)) {
            environment[name] = value;
            plain.push(name);
            continue;
        }
        // A shell would lose or change it. So it comes under another name, which `env` changes back.
        const other = `OPENCODE_PLUGIN_BRIDGE_${renamed.length}`;
        environment[other] = value;
        plain.push(other);
        renamed.push([other, name.replace(/[\\']/g, '\\$&')]);
    }
    return {
        command: [
            '/bin/sh',
            '-c',
            SCRIPT,
            'opencode-plugin-bridge',
            [...inherited, ...plain].join(' '),
            files.join(' '),
            base,
            ...(renamed.length
                ? [
                      '-S',
                      // Options first, as `env` wants it.
                      [
                          ...renamed.map(([other]) => `-u ${other}`),
                          ...renamed.map(
                              ([other, name]) => `'${name}='"\${${other}}"`,
                          ),
                      ].join(' '),
                  ]
                : []),
            // To `env`, such a command would be a variable or an option.
            ...(/^-|=/.test(command)
                ? ['/bin/sh', '-c', 'exec "$0" "$@"']
                : []),
            command,
            ...args,
        ],
        environment,
    };
}
