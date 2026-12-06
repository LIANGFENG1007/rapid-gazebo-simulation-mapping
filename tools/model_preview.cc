#include <algorithm>
#include <array>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <unordered_set>

#include <gz/common/Material.hh>
#include <gz/common/Mesh.hh>
#include <gz/common/MeshManager.hh>
#include <gz/common/SubMesh.hh>
#include <sdf/Box.hh>
#include <sdf/Capsule.hh>
#include <sdf/Cone.hh>
#include <sdf/Cylinder.hh>
#include <sdf/Ellipsoid.hh>
#include <sdf/Geometry.hh>
#include <sdf/Link.hh>
#include <sdf/Material.hh>
#include <sdf/Mesh.hh>
#include <sdf/Model.hh>
#include <sdf/ParserConfig.hh>
#include <sdf/Plane.hh>
#include <sdf/Root.hh>
#include <sdf/Sphere.hh>
#include <sdf/Visual.hh>

namespace fs = std::filesystem;
using gz::math::Color;
using gz::math::Pose3d;
using gz::math::Vector3d;
using gz::common::Mesh;
using gz::common::SubMesh;

namespace
{
class Preview
{
  public: Preview(const fs::path &root, const fs::path &output)
      : root(fs::canonical(root)), file(output, std::ios::binary)
  {
    if (!file)
      throw std::runtime_error("Could not open preview output");
    file.seekp(6 * sizeof(float));
  }

  public: fs::path Resolve(const std::string &uri, const fs::path &relativeTo) const
  {
    const std::string modelScheme = "model://";
    const std::string fileScheme = "file://";
    const bool fromModel = uri.rfind(modelScheme, 0) == 0;
    const bool fromFile = uri.rfind(fileScheme, 0) == 0;
    if (uri.empty() || (!fromModel && !fromFile && uri.find("://") != std::string::npos))
      return {};

    const auto path = fs::path(uri.substr(fromModel ? modelScheme.size() : fromFile ? fileScheme.size() : 0));
    for (const auto &base : {fromModel ? root : relativeTo, root})
    {
      std::error_code error;
      const auto candidate = fs::canonical(base / path, error);
      if (error)
        continue;
      const auto inside = candidate.lexically_relative(root);
      if (!inside.empty() && *inside.begin() != "..")
        return candidate;
    }
    return {};
  }

  public: void Add(const sdf::Model &model, const Pose3d &parent)
  {
    for (uint64_t index = 0; index < model.LinkCount(); ++index)
    {
      const auto *link = model.LinkByIndex(index);
      Pose3d linkPose;
      if (!link->SemanticPose().Resolve(linkPose).empty())
        continue;
      for (uint64_t visualIndex = 0; visualIndex < link->VisualCount(); ++visualIndex)
      {
        const auto *visual = link->VisualByIndex(visualIndex);
        Pose3d localPose;
        if (visual->Geom() && visual->SemanticPose().Resolve(localPose).empty())
          AddVisual(*visual, parent * linkPose * localPose);
      }
    }
    for (uint64_t index = 0; index < model.ModelCount(); ++index)
    {
      const auto *nested = model.ModelByIndex(index);
      Pose3d localPose;
      if (nested->SemanticPose().Resolve(localPose).empty())
        Add(*nested, parent * localPose);
    }
  }

  public: void Finish()
  {
    if (!vertices)
      throw std::runtime_error("This model contains no supported visual mesh");
    file.seekp(0);
    const std::array<float, 6> bounds{static_cast<float>(lower.X()), static_cast<float>(lower.Y()),
      static_cast<float>(lower.Z()), static_cast<float>(upper.X()), static_cast<float>(upper.Y()),
      static_cast<float>(upper.Z())};
    file.write(reinterpret_cast<const char *>(bounds.data()), sizeof(bounds));
    file.flush();
    if (!file)
      throw std::runtime_error("Could not write model preview");
  }

  private: const Mesh *Primitive(const sdf::Geometry &geometry)
  {
    auto *manager = gz::common::MeshManager::Instance();
    const auto name = "rapid_preview_primitive_" + std::to_string(++primitives);
    using T = sdf::GeometryType;
    switch (geometry.Type())
    {
      case T::BOX:
        manager->CreateBox(name, geometry.BoxShape()->Size(), {1, 1});
        break;
      case T::CYLINDER:
        manager->CreateCylinder(name, geometry.CylinderShape()->Radius(),
                                geometry.CylinderShape()->Length(), 2, 24);
        break;
      case T::SPHERE:
        manager->CreateSphere(name, geometry.SphereShape()->Radius(), 16, 24);
        break;
      case T::ELLIPSOID:
        manager->CreateEllipsoid(name, geometry.EllipsoidShape()->Radii(), 16, 24);
        break;
      case T::CAPSULE:
        manager->CreateCapsule(name, geometry.CapsuleShape()->Radius(),
                               geometry.CapsuleShape()->Length(), 16, 24);
        break;
      case T::CONE:
        manager->CreateCone(name, geometry.ConeShape()->Radius(),
                            geometry.ConeShape()->Length(), 2, 24);
        break;
      case T::PLANE:
        manager->CreatePlane(name, geometry.PlaneShape()->Normal(), 0,
                             geometry.PlaneShape()->Size(), {1, 1}, {1, 1});
        break;
      default:
        return nullptr;
    }
    return manager->MeshByName(name);
  }

  private: void AddVisual(const sdf::Visual &visual, const Pose3d &pose)
  {
    const auto *shape = visual.Geom()->MeshShape();
    const Mesh *mesh = nullptr;
    auto scale = Vector3d::One;
    if (shape)
    {
      const auto path = Resolve(shape->Uri(), fs::path(shape->FilePath()).parent_path());
      if (path.empty())
        return;
      mesh = gz::common::MeshManager::Instance()->Load(path.string());
      scale = shape->Scale();
    }
    else
    {
      mesh = Primitive(*visual.Geom());
    }
    if (!mesh || !scale.IsFinite() || scale.X() == 0 || scale.Y() == 0 || scale.Z() == 0)
      return;

    for (unsigned index = 0; index < mesh->SubMeshCount(); ++index)
    {
      const auto part = mesh->SubMeshByIndex(index).lock();
      if (!part || part->SubMeshPrimitiveType() != SubMesh::TRIANGLES)
        continue;
      if (shape && !shape->Submesh().empty() && shape->Submesh() != part->Name())
        continue;
      const auto center = shape && shape->CenterSubmesh() ? (part->Min() + part->Max()) / 2 : Vector3d::Zero;
      Color color(0.55, 0.61, 0.64, 1);
      if (const auto *material = visual.Material())
        color = material->Diffuse();
      else if (const auto materialIndex = part->GetMaterialIndex())
      {
        if (const auto material = mesh->MaterialByIndex(*materialIndex))
          color = material->Diffuse();
      }

      // Dense CAD assets need less detail in a placement preview. Combine
      // nearby vertices of each material and discard collapsed/duplicate faces.
      const auto minimum = part->Min();
      const auto extent = part->Max() - minimum;
      const double cell = part->IndexCount() > 4500 ? extent.Max() / 52 : 0;
      std::unordered_set<uint64_t> triangles;
      for (unsigned offset = 0; offset + 2 < part->IndexCount(); offset += 3)
      {
        const std::array<unsigned, 3> indices{static_cast<unsigned>(part->Index(offset)),
          static_cast<unsigned>(part->Index(offset + 1)), static_cast<unsigned>(part->Index(offset + 2))};
        std::array<Vector3d, 3> positions;
        std::array<uint64_t, 3> cells{};
        for (unsigned i = 0; i < indices.size(); ++i)
        {
          auto vertex = part->Vertex(indices[i]);
          if (cell > 0 && vertex.IsFinite())
          {
            for (unsigned axis = 0; axis < 3; ++axis)
            {
              const auto coordinate = static_cast<uint64_t>(std::lround((vertex[axis] - minimum[axis]) / cell));
              cells[i] = (cells[i] << 6) | coordinate;
              vertex[axis] = minimum[axis] + coordinate * cell;
            }
          }
          positions[i] = pose.CoordPositionAdd((vertex - center) * scale);
        }
        if (cell > 0)
        {
          std::sort(cells.begin(), cells.end());
          if (cells[0] == cells[1] || cells[1] == cells[2]
              || !triangles.insert((cells[0] << 36) | (cells[1] << 18) | cells[2]).second)
            continue;
        }
        if (!std::all_of(positions.begin(), positions.end(), [](const auto &p) { return p.IsFinite(); }))
          continue;
        const auto flat = (positions[1] - positions[0]).Cross(positions[2] - positions[0]).Normalized();
        for (unsigned i = 0; i < indices.size(); ++i)
        {
          const auto normal = indices[i] < part->NormalCount()
            ? pose.Rot().RotateVector((part->Normal(indices[i]) / scale).Normalized()) : flat;
          WriteVertex(positions[i], normal.IsFinite() ? normal : flat, color);
        }
      }
    }
  }

  private: void WriteVertex(const Vector3d &p, const Vector3d &n, const Color &c)
  {
    if (++vertices > 2'000'000)
      throw std::runtime_error("Visual mesh exceeds the editor preview size limit");
    lower.Min(p);
    upper.Max(p);
    const std::array<float, 9> vertex{static_cast<float>(p.X()), static_cast<float>(p.Y()),
      static_cast<float>(p.Z()), static_cast<float>(n.X()), static_cast<float>(n.Y()),
      static_cast<float>(n.Z()), std::clamp(c.R(), 0.07f, 1.0f), std::clamp(c.G(), 0.07f, 1.0f),
      std::clamp(c.B(), 0.07f, 1.0f)};
    file.write(reinterpret_cast<const char *>(vertex.data()), sizeof(vertex));
  }

  private: const fs::path root;
  private: std::ofstream file;
  private: static constexpr double limit = std::numeric_limits<double>::max();
  private: unsigned vertices = 0;
  private: unsigned primitives = 0;
  private: Vector3d lower{limit, limit, limit};
  private: Vector3d upper{-limit, -limit, -limit};
};
}

int main(int argc, char **argv)
{
  if (argc != 4)
    return 2;
  try
  {
    const auto root = fs::path(argv[1]);
    Preview preview(root, argv[3]);
    sdf::ParserConfig config;
    config.AddURIPath("model://", root.string());
    config.SetFindCallback([&](const std::string &uri) { return preview.Resolve(uri, root).string(); });
    sdf::Root sdf;
    const auto errors = sdf.Load(argv[2], config);
    if (!sdf.Model())
    {
      for (const auto &error : errors)
        std::cerr << error.Message() << '\n';
      return 1;
    }
    // A spawned SDF include sets the outermost model pose. Internal link
    // and child-model poses retain the transforms resolved by SDFormat.
    preview.Add(*sdf.Model(), Pose3d::Zero);
    preview.Finish();
    return 0;
  }
  catch (const std::exception &error)
  {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
