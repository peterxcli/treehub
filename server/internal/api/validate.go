package api

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// Hand-written checks instead of regexp: they are exact and keep the Wasm small.

const maxTitleLength = 300 // characters

func isAlnum(c byte) bool {
	return 'a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9'
}

// validLogin follows GitHub's handle rules: an alphanumeric first character,
// then alphanumerics or hyphens, at most 39 characters. Repository owners are
// handles too.
func validLogin(s string) bool {
	if len(s) < 1 || len(s) > 39 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if !isAlnum(s[i]) && (s[i] != '-' || i == 0) {
			return false
		}
	}
	return true
}

// validRepoName allows what GitHub allows in repository names.
func validRepoName(s string) bool {
	if len(s) < 1 || len(s) > 100 || s == "." || s == ".." {
		return false
	}
	for i := 0; i < len(s); i++ {
		if c := s[i]; !isAlnum(c) && c != '.' && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

// validExtensionID matches Chrome extension IDs: 32 letters a-p.
func validExtensionID(s string) bool {
	if len(s) != 32 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 'a' || s[i] > 'p' {
			return false
		}
	}
	return true
}

// isHex tells whether s is hexadecimal digits only, in lower case.
func isHex(s string) bool {
	for i := 0; i < len(s); i++ {
		if c := s[i]; (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// validOid matches the hash of a git commit: 40 hexadecimal digits (SHA-1) or 64
// (SHA-256).
func validOid(s string) bool {
	return (len(s) == 40 || len(s) == 64) && isHex(s)
}

// validDoc matches the name of a document that editors write together (see
// migrations/0009_goal_docs.sql): 32 hexadecimal digits.
func validDoc(s string) bool {
	return len(s) == 32 && isHex(s)
}

// isJSONObject tells whether s is a JSON object of at most limit bytes: what
// the extension saves of GitHub, which the server keeps without looking into it.
func isJSONObject(s string, limit int) bool {
	return len(s) >= 2 && len(s) <= limit && s[0] == '{' && json.Valid([]byte(s))
}

// validJiraSite accepts the host of a site of Jira Cloud, like
// "example.atlassian.net": lower-case letters, digits, and inside it dashes and
// dots, at least one dot.
func validJiraSite(s string) bool {
	if !strings.Contains(s, ".") {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		inside := i > 0 && i < len(s)-1
		switch {
		case c >= 'a' && c <= 'z', c >= '0' && c <= '9', inside && (c == '-' || c == '.'):
		default:
			return false
		}
	}
	return true
}

// validIssueKey accepts what names an issue: its key in Jira, a project like
// "HDDS", a dash and a number. That is all for an issue in Apache's Jira; one
// of Jira Cloud has its site and a slash before it, like
// "example.atlassian.net/TEAM-12".
func validIssueKey(s string) bool {
	if len(s) > maxIssueKey {
		return false
	}
	if slash := strings.IndexByte(s, '/'); slash >= 0 {
		if !validJiraSite(s[:slash]) {
			return false
		}
		s = s[slash+1:]
	}
	dash := strings.LastIndexByte(s, '-')
	if dash < 1 || dash == len(s)-1 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isDigit := c >= '0' && c <= '9'
		switch {
		case i == dash, i > dash && isDigit, i < dash && c >= 'A' && c <= 'Z', i > 0 && i < dash && (isDigit || c == '_'):
		default:
			return false
		}
	}
	return true
}

// validNonce accepts 16-64 base64url characters.
func validNonce(s string) bool {
	if len(s) < 16 || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if c := s[i]; !isAlnum(c) && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

func (c Config) extensionAllowed(ext string) bool {
	if !validExtensionID(ext) {
		return false
	}
	for _, id := range c.AllowedExtensionIDs {
		if id == ext {
			return true
		}
	}
	return false
}

// ParseList splits a comma-separated variable such as ALLOWED_EXTENSION_IDS.
func ParseList(s string) []string {
	var out []string
	for _, v := range strings.Split(s, ",") {
		if v = strings.TrimSpace(v); v != "" {
			out = append(out, v)
		}
	}
	return out
}

// repoParam returns "owner/name" from the path, spelled as given; the
// database compares repos case-insensitively (COLLATE NOCASE).
func repoParam(r *http.Request) (string, error) {
	owner, name := param(r, "owner"), param(r, "name")
	if !validLogin(owner) || !validRepoName(name) {
		return "", badRequest("invalid_repo", errors.New("expected /{owner}/{name} of a GitHub repository"))
	}
	return owner + "/" + name, nil
}

// parsePositive parses 1..2^31-1 written with digits only, without a sign or
// leading zeros, so every number has exactly one spelling.
func parsePositive(s string) (int64, bool) {
	if len(s) < 1 || len(s) > 10 || s[0] == '0' {
		return 0, false
	}
	var n int64
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
		n = n*10 + int64(s[i]-'0')
	}
	if n > math.MaxInt32 {
		return 0, false
	}
	return n, true
}

// numberParam returns the pull request number from the path: 1..2^31-1,
// digits only.
func numberParam(r *http.Request) (int64, error) {
	n, ok := parsePositive(param(r, "number"))
	if !ok {
		return 0, badRequest("invalid_number", errors.New("expected a pull request number between 1 and 2147483647"))
	}
	return n, nil
}

// versionParam returns the version of the item the change was made from.
func versionParam(r *http.Request) (int64, error) {
	v := r.URL.Query().Get("version")
	if v == "0" {
		return 0, nil // not saved yet when the user changed it
	}
	n, ok := parsePositive(v)
	if !ok {
		return 0, badRequest("invalid_request", errors.New("version must be the version of the item"))
	}
	return n, nil
}

// timeParam normalizes an RFC 3339 time from a browser, whose clock may be
// ahead: it is now at the latest.
func (s *Server) timeParam(name, value string) (string, error) {
	t, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return "", badRequest("invalid_body", errors.New(name+" must be an RFC 3339 time"))
	}
	if now := s.now(); t.After(now) {
		t = now
	}
	return historyTime(t), nil
}

// normalizeTitle trims a pull request title and cuts it to 300 characters;
// an empty title clears the stored one.
func normalizeTitle(s string) *string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) > maxTitleLength {
		s = strings.TrimSpace(string([]rune(s)[:maxTitleLength]))
	}
	if s == "" {
		return nil
	}
	return &s
}
