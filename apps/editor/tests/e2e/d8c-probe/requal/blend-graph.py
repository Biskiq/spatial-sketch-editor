"""Print every material node graph in a .blend (Blender: `Blender -b --factory-startup <file> --python blend-graph.py`)."""
import bpy
for m in bpy.data.materials:
    if not m.use_nodes: continue
    print("MATERIAL", m.name, "blend_method", getattr(m,'blend_method',None))
    for n in m.node_tree.nodes:
        extra = ''
        if n.type=='TEX_IMAGE' and n.image: extra = f' image={n.image.name} cs={n.image.colorspace_settings.name}'
        if n.type=='MATH': extra=f' op={n.operation} vals={[i.default_value for i in n.inputs]}'
        if n.type=='INVERT': extra=f' fac={n.inputs[0].default_value}'
        print("  NODE", n.type, n.name, extra)
    for l in m.node_tree.links:
        print("  LINK", l.from_node.name, l.from_socket.name, "->", l.to_node.name, l.to_socket.name)
    for n in m.node_tree.nodes:
        if n.type=='BSDF_PRINCIPLED':
            for i in n.inputs:
                if not i.is_linked and i.name in ('Alpha','Transmission Weight','Transmission','Roughness','Metallic','IOR'):
                    print("   INPUT", i.name, i.default_value)
