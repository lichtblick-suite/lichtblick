// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ExtensionModule } from "@lichtblick/suite";

const HelloWorld: ExtensionModule = {
  activate(context) {
    context.registerPanel({
      name: "Hello World",
      initPanel: ({ panelElement }) => {
        const root = document.createElement("div");
        root.textContent = "Hello World";
        root.style.padding = "16px";
        panelElement.appendChild(root);
        return () => { panelElement.removeChild(root); };
      },
    });
  },
};

export default HelloWorld;
