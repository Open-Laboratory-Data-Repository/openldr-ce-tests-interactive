import React, { useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "./components/button";
import { Badge } from "./components/badge";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "./components/select";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "./components/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "./components/dialog";
import { checklistParts } from "../view.mjs";
export { Button, Badge };
export const query = new URLSearchParams(location.search);
export const runLink = (id) => "/?run=" + encodeURIComponent(id);
export function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
export function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
export function Rich({ text = "" }) {
  return checklistParts(text).map((p, i) =>
    p.tag ? React.createElement(p.tag, { key: i }, p.text) : p.text,
  );
}
export function Link({ href, children, variant = "outline", ...props }) {
  return (
    <Button asChild variant={variant} {...props}>
      <a href={href}>{children}</a>
    </Button>
  );
}
export function Choice({ label, value, onChange, options }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((v) => {
          const [id, text] = Array.isArray(v) ? v : [v, v];
          return (
            <SelectItem key={id} value={id}>
              {text}
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
export function Menu({ label, items, noted }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={label}
          variant={noted ? "secondary" : "ghost"}
          size="icon-sm"
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map(([title, fn]) => (
          <DropdownMenuItem key={title} onSelect={fn}>
            {title}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function Modal({ title, description, children, close }) {
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <DialogContent className="max-h-[88dvh] overflow-auto sm:max-w-xl">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  );
}
const labels = {
  pass: "Passed",
  fail: "Failed",
  bug: "Bug",
  blocked: "Blocked",
  given: "Given",
  todo: "Unstarted",
  open: "In progress",
  idle: "Quiet",
  missing: "No run yet",
  ended: "Awaiting score",
};
export function State({ value, children }) {
  return (
    <Badge variant="secondary" className={"state s-" + value}>
      {children ??
        labels[value] ??
        value.charAt(0).toUpperCase() + value.slice(1)}
    </Badge>
  );
}
export function HeaderBlock({ title, meta, action, eyebrow }) {
  return (
    <div className="headblock">
      <div>
        {eyebrow && <small className="eyebrow">{eyebrow}</small>}
        <h1>{title}</h1>
        <div className="meta">{meta}</div>
      </div>
      {action}
    </div>
  );
}
