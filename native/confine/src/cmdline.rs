//! The command line Windows hands a program, quoted so the program's own parser gives back the
//! arguments as they were.

fn quote(argument: &str, line: &mut String) {
    if !argument.is_empty() && !argument.contains([' ', '\t', '\n', '\x0b', '"']) {
        line.push_str(argument);
        return;
    }
    line.push('"');
    let mut backslashes = 0;
    for character in argument.chars() {
        match character {
            '\\' => backslashes += 1,
            '"' => {
                // Backslashes before a quote are doubled, and the quote itself escaped.
                line.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                line.push('"');
                backslashes = 0;
            }
            _ => {
                line.extend(std::iter::repeat_n('\\', backslashes));
                line.push(character);
                backslashes = 0;
            }
        }
    }
    // Backslashes before the closing quote are doubled so it stays a closing quote.
    line.extend(std::iter::repeat_n('\\', backslashes * 2));
    line.push('"');
}

pub fn command_line(program: &str, arguments: &[String]) -> String {
    let mut line = String::new();
    // The program's name is always quoted: its parser reads the first part by other rules.
    line.push('"');
    line.push_str(program);
    line.push('"');
    for argument in arguments {
        line.push(' ');
        quote(argument, &mut line);
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(arguments: &[&str]) -> String {
        let owned: Vec<String> = arguments.iter().map(|text| (*text).to_owned()).collect();
        command_line("C:\\Tools\\a b\\tool.exe", &owned)
    }

    #[test]
    fn quotes_only_what_needs_it() {
        assert_eq!(
            line(&["--print", "a b", ""]),
            "\"C:\\Tools\\a b\\tool.exe\" --print \"a b\" \"\""
        );
    }

    #[test]
    fn escapes_quotes_and_the_backslashes_before_them() {
        assert_eq!(
            line(&["say \"hi\""]),
            "\"C:\\Tools\\a b\\tool.exe\" \"say \\\"hi\\\"\""
        );
        assert_eq!(
            line(&["C:\\a b\\"]),
            "\"C:\\Tools\\a b\\tool.exe\" \"C:\\a b\\\\\""
        );
        assert_eq!(
            line(&["a\\\"b"]),
            "\"C:\\Tools\\a b\\tool.exe\" \"a\\\\\\\"b\""
        );
        assert_eq!(
            line(&["C:\\plain\\"]),
            "\"C:\\Tools\\a b\\tool.exe\" C:\\plain\\"
        );
    }
}
