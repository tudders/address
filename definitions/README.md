# Definitions

This directory will be the source of truth for the data contracts used by the applications in this
repository. It will describe the shape of data before application logic is built around it, giving
each app the same strict, stable reference skeleton.

The definitions added here will include:

- shared interfaces and data types;
- KV namespaces, key formats, and stored value shapes;
- R2 buckets, object-key conventions, metadata, and payload shapes;
- D1 schemas, relationships, constraints, and inferred record types; and
- JSON validation schemas for data entering or crossing application boundaries.

These definitions are authoritative contracts, not loose examples or duplicated documentation. An
application may consume, validate, or implement behavior around them, but it should not independently
redeclare their meaning. Changes should be deliberate because they can affect storage compatibility,
validation, migrations, and every consuming app.

## Reading of the request

The goal is to establish a definitions-first layer before adding implementation. This layer should
make the permitted data, its types, its persistence shape, and its validation rules explicit. App
logic can then be built against those contracts rather than allowing each app or infrastructure
adapter to invent its own interpretation.

For now, this README is the only file in the directory. The exact layout, formats, generation flow,
and ownership rules for individual definitions will be decided when the first definitions are added.
