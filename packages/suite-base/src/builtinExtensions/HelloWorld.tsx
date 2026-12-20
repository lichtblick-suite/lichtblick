// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { createRoot } from "react-dom/client";

import { ExtensionModule } from "@lichtblick/suite";

const HelloWorld: ExtensionModule = {
  activate(context) {
    context.registerPanel({
      name: "Hello World",
      initPanel: ({ panelElement }) => {
        const root = createRoot(panelElement);
        root.render(<div style={{ padding: 16 }}>Hello World</div>);
        return () => { root.unmount(); };
      },
    });
  },
};

export default HelloWorld;
