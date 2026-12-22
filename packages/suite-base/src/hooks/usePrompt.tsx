// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Button, Dialog, DialogActions, DialogContent, TextField, Typography } from "@mui/material";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useKeyPressEvent } from "react-use";

import Stack from "@lichtblick/suite-base/components/Stack";

type PromptOptions = {
  title: string;
  subText?: string;
  placeholder?: string;
  initialValue?: string;
  label?: string;

  // Map the user-provided value to another value before returning it from prompt(). This function
  // may throw an error; if it does, it will present as a validation error and the user will not be
  // allowed to submit the prompt. (Note: ideally this would be generic `(value: string) => T`, but
  // when doing that it's hard to keep it as an optional field since there is only a sensible
  // default when T == string. See https://github.com/microsoft/TypeScript/issues/43425)
  transformer?: (value: string) => string;
};

type ModalPromptProps = PromptOptions & {
  onComplete: (value: string | undefined) => void;
};

function ModalPrompt({
  onComplete: originalOnComplete,
  title,
  subText,
  placeholder,
  initialValue,
  label,
  transformer,
}: ModalPromptProps) {
  const [value, setValue] = useState(initialValue ?? "");
  const errorMessage = useMemo<string | undefined>(() => {
    if (value === "") {
      return undefined;
    }
    try {
      transformer?.(value);
      return undefined;
    } catch (err: unknown) {
      return (err as Error).toString();
    }
  }, [transformer, value]);

  const onConfirmAction = () => {
    try {
      onComplete(transformer ? transformer(value) : value);
    } catch (err: unknown) {
      console.error(err);
      onComplete(undefined);
    }
  };

  const onSubmitAction = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onConfirmAction();
  };

  const completed = useRef(false);
  const onComplete = useCallback(
    (result: string | undefined) => {
      if (!completed.current) {
        completed.current = true;
        originalOnComplete(result);
      }
    },
    [originalOnComplete],
  );

  useKeyPressEvent("Enter", onConfirmAction);

  // Ensure we still call onComplete(undefined) when the component unmounts, if it hasn't been
  // called already
  useEffect(() => {
    return () => {
      onComplete(undefined);
    };
  }, [onComplete]);

  return (
    <Dialog
      open
      maxWidth="xs"
      fullWidth
      onClose={() => {
        onComplete(undefined);
      }}
    >
      <form onSubmit={onSubmitAction}>
        <Stack paddingX={3} paddingTop={2}>
          <Typography variant="h4" style={{ fontWeight: 600 }} gutterBottom>
            {title}
          </Typography>
          {subText && (
            <Typography variant="body1" color="text.secondary">
              {subText}
            </Typography>
          )}
        </Stack>
        <DialogContent>
          <TextField
            label={label}
            autoFocus
            fullWidth
            placeholder={placeholder}
            value={value}
            error={errorMessage != undefined}
            helperText={errorMessage}
            slotProps={{
              formHelperText: {
                variant: "standard",
              },
            }}
            onChange={(event) => {
              setValue(event.target.value);
            }}
          />
        </DialogContent>
        <DialogActions>
          <Button
            color="inherit"
            size="large"
            variant="outlined"
            onClick={() => {
              onComplete(undefined);
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="contained"
            size="large"
            disabled={value === "" || errorMessage != undefined}
          >
            OK
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// Returns a function that can be used similarly to the DOM prompt(), but
// backed by a React element rather than a native modal, and asynchronous.
export function usePrompt(): [
  prompt: (options: PromptOptions) => Promise<string | undefined>,
  promptModal: React.JSX.Element | undefined,
] {
  const [modal, setModal] = useState<React.JSX.Element | undefined>();

  const runPrompt = useCallback(async (options: PromptOptions) => {
    return await new Promise<string | undefined>((resolve) => {
      setModal(
        <ModalPrompt
          {...options}
          onComplete={(value) => {
            resolve(value);
            setModal(undefined);
          }}
        />,
      );
    });
  }, []);

  return [runPrompt, modal];
}

export type { PromptOptions };
