/** Hooks of Codex CLI in every form that its hash of a declaration tells apart. As text: a number's spelling counts. */
export const DECLARATIONS: Record<string, string[]> = {
    PreToolUse: [
        `{"hooks":[{"type":"command","command":"echo"}]}`,
        `{"matcher":"Bash","hooks":[{"type":"command","command":"echo","timeout":5}]}`,
        `{"matcher":"","hooks":[{"type":"command","command":"echo"}]}`,
        `{"matcher":"*","hooks":[{"type":"command","command":"echo","timeout":0}]}`,
        `{"matcher":null,"hooks":[{"type":"command","command":"echo","timeout":null,"statusMessage":null,"onFailure":null}]}`,
        `{"matcher":"^mcp__.*\\\\.é$","hooks":[{"type":"command","command":"é \\u2028 \\u0001\\u007f \\\\ \\"q\\" / \\n","statusMessage":"Checking"}]}`,
        `{"hooks":[{"type":"command","command":"a","onFailure":"block"},{"type":"command","command":"a","onFailure":"continue"}]}`,
        `{"hooks":[{"type":"command","command":"a","includeWorkspaceRoots":true},{"type":"command","command":"a","includeWorkspaceRoots":false}]}`,
        `{"hooks":[{"type":"command","command":"a","async":true},{"type":"command","command":"a","async":false}]}`,
        `{"hooks":[{"type":"command","command":"a","additionalContextLimit":0},{"type":"command","command":"a","additionalContextLimit":2500},{"type":"command","command":"a","additionalContextLimit":20000}]}`,
        `{"hooks":[{"type":"command","command":"a","commandWindows":"b","if":"Bash(x)","once":true}]}`,
        `{"hooks":[{"type":"mcp_tool","server":"srv","tool":"echo"}]}`,
        `{"matcher":"Bash|apply_patch","hooks":[{"type":"mcp_tool","server":"srv","tool":"echo","input":{},"timeout":7,"onFailure":"block","statusMessage":"s"}]}`,
        `{"hooks":[{"type":"mcp_tool","server":"srv","tool":"echo","input":{"b":[1,1.50,-0,1e3,1E3,1e-7,2E+2],"a":{"é":"\${tool_input}","z":true,"Z":false,"10":1,"9":2}}}]}`,
        `{"hooks":[{"type":"mcp_tool","server":"srv","tool":"echo","additionalContextLimit":0},{"type":"mcp_tool","server":"srv","tool":"echo","additionalContextLimit":10001},{"type":"mcp_tool","server":"srv","tool":"echo","additionalContextLimit":9}]}`,
        `{"hooks":[{"type":"command","command":"b"}]}`,
    ],
    PermissionRequest: [
        `{"matcher":"Bash","hooks":[{"type":"command","command":"echo","additionalContextLimit":9}]}`,
    ],
    PostToolUse: [
        `{"matcher":"Write","hooks":[{"type":"command","command":"echo","additionalContextLimit":9}]}`,
    ],
    PreCompact: [
        `{"matcher":"auto","hooks":[{"type":"command","command":"echo"}]}`,
    ],
    PostCompact: [
        `{"matcher":"manual","hooks":[{"type":"mcp_tool","server":"srv","tool":"echo"}]}`,
    ],
    SessionStart: [
        `{"matcher":"startup","hooks":[{"type":"command","command":"echo"}]}`,
    ],
    SessionEnd: [
        `{"matcher":"other","hooks":[{"type":"command","command":"echo"},{"type":"command","command":"echo","timeout":60},{"type":"command","command":"echo","timeout":0},{"type":"command","command":"echo","async":true}]}`,
    ],
    UserPromptSubmit: [
        `{"matcher":"ignored","hooks":[{"type":"command","command":"echo"}]}`,
    ],
    SubagentStart: [
        `{"matcher":"default","hooks":[{"type":"command","command":"echo"}]}`,
    ],
    SubagentStop: [
        `{"matcher":"default","hooks":[{"type":"command","command":"echo"}]}`,
    ],
    Stop: [
        `{"matcher":"ignored","hooks":[{"type":"command","command":"echo"}]}`,
    ],
    Interrupt: [
        `{"matcher":"ignored","hooks":[{"type":"command","command":"echo","timeout":2}]}`,
    ],
};

/** All of them as one hooks file. */
export const HOOKS_FILE = `{"description":"d","hooks":{${Object.entries(
    DECLARATIONS,
)
    .map(([event, groups]) => `${JSON.stringify(event)}:[${groups.join(',')}]`)
    .join(',')}}}`;
